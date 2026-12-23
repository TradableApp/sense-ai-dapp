import { readFileSync } from 'node:fs';
import path, { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { E2E_DIR, sourceFiles, stripComments } from './source-scan';

/**
 * The payment gate (`usePaymentGate`: the fee token check, the remote prompts switch and the
 * oracle key check together) decides nothing by itself: it has to be asked at each place that sends a
 * payment. Nothing renders those components in a unit test, so this reads the source and
 * pins each place. Deleting one of them leaves every other test green.
 */
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8');

/** The source as the checks below see it: code only, so a commented-out call does not count. */
const code = (file: string) => stripComments(read(file));

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where `statement` stands as whole lines of code, or -1. Whole lines, so a condition
 * added before or after it (`if (false) …`, `… && false`) is not the statement any more.
 * A space in `statement` matches any run of whitespace, so the formatter may wrap it.
 */
function statementAt(source: string, statement: string): number {
	const words = escape(statement).replace(/ /g, '\\s+');
	const line = new RegExp(`^[ \\t]*${words}[ \\t]*$`, 'm');
	return line.exec(stripComments(source))?.index ?? -1;
}

const hasStatement = (source: string, statement: string) => statementAt(source, statement) > -1;

/** Whether `name` is one of the conditions joined by `||` in `expression`, as it stands. */
function isOperandOf(expression: string, name: string): boolean {
	return stripComments(expression)
		.split('||')
		.some(operand => operand.trim() === name);
}

/** Where the `{…}` opened at `open` closes, counting nested braces; -1 if it never does. */
function closingBrace(text: string, open: number): number {
	let depth = 0;
	for (let i = open; i < text.length; i += 1) {
		if (text[i] === '{') depth += 1;
		if (text[i] === '}') depth -= 1;
		if (depth === 0) return i;
	}
	return -1;
}

/**
 * The opening tag that starts at `start` (`<Tag` … `>`), skipping a `>` inside `{…}` and
 * anything inside a quoted attribute value.
 */
function openingTagAt(text: string, start: number): string {
	let depth = 0;
	for (let i = start; i < text.length; i += 1) {
		const char = text[i];
		if (depth === 0 && (char === '"' || char === "'")) {
			// A quoted attribute value: nothing inside it opens, closes or ends the tag.
			const end = text.indexOf(char, i + 1);
			if (end === -1) break;
			i = end;
		} else if (char === '{') depth += 1;
		else if (char === '}') depth -= 1;
		else if (char === '>' && depth === 0) return text.slice(start, i + 1);
	}
	throw new Error('an opening tag that never closes');
}

/**
 * The `name={…}` expression of the `<tag …>` element whose own opening tag holds `marker`
 * (the handler that sends). Only that tag is read, so no other element's attribute can
 * stand in for it. Throws when the element or the attribute cannot be found.
 */
function attributeOf(source: string, tag: string, marker: string, name: string): string {
	const at = source.indexOf(marker);
	if (at === -1) throw new Error(`${marker} not found`);
	const start = source.lastIndexOf(`<${tag}`, at);
	if (start === -1) throw new Error(`no <${tag}> before ${marker}`);
	const opening = openingTagAt(source, start);
	// The tag's last character is at start + opening.length - 1; a marker after it is outside.
	if (start + opening.length <= at) throw new Error(`${marker} is not inside a <${tag}> tag`);
	const attribute = opening.search(new RegExp(`\\s${name}=\\{`));
	if (attribute === -1) throw new Error(`the <${tag}> with ${marker} has no ${name}`);
	const open = opening.indexOf('{', attribute);
	const close = closingBrace(opening, open);
	if (close === -1) throw new Error(`the ${name} of <${tag}> never closes`);
	return opening.slice(open + 1, close).trim();
}

/** The `disabled` expression of the element that sends: see `attributeOf`. */
const disabledOf = (source: string, tag: string, marker: string): string =>
	attributeOf(source, tag, marker, 'disabled');

/** Where each `{` still open at `at` stands, the innermost first. */
function openBracesBefore(source: string, at: number): number[] {
	const open: number[] = [];
	let closed = 0;
	for (let i = at - 1; i >= 0; i -= 1) {
		if (source[i] === '}') closed += 1;
		else if (source[i] === '{' && closed > 0) closed -= 1;
		else if (source[i] === '{') open.push(i);
	}
	return open;
}

/** Whether the `{` at `at` opens a block of statements (`) {`, `=> {`, `else {`), not JSX. */
const opensBlock = (source: string, at: number) => /(?:\)|=>|\belse)\s*$/.test(source.slice(0, at));

/**
 * All that can decide whether `<tag …>` is rendered: the source from the outermost JSX `{…}`
 * around it up to the tag, so every condition it is nested in, whatever braces they hold. It
 * takes in the siblings before it too, so it can ask too much but not too little. Not read: a
 * condition given another name outside that `{…}`, and braces inside strings are counted as
 * braces. Throws when the tag, or a `{…}` around it, cannot be found.
 */
function renderConditionOf(source: string, tag: string): string {
	const at = source.search(new RegExp(`<${tag}\\b`));
	if (at === -1) throw new Error(`no <${tag}>`);
	const outermost = openBracesBefore(source, at)
		.filter(open => !opensBlock(source, open))
		.at(-1);
	if (outermost === undefined) throw new Error(`no condition before <${tag}>`);
	return source.slice(outermost + 1, at);
}

/** Whether an expression depends on the payment gate or anything it reads. */
const isGatedByCheck = (expression: string) =>
	/SwitchedOff|feeTokenCheck|paymentGate|promptsSwitch|oracleKey|blocks\(/i.test(expression);

/** What getting money back must never mention: the gate, or anything it reads. */
const GATE_WORDS = [
	'refuseIfSwitchedOff',
	'paymentGate',
	'feeTokenCheck',
	'promptsSwitch',
	'oracleKey',
];

/** The body of the `useMutation` assigned to `name`, up to the next mutation or the return. */
function mutationBody(source: string, name: string): string {
	const start = source.indexOf(`const ${name} = useMutation(`);
	expect(start, `${name} not found`).toBeGreaterThan(-1);
	const rest = source.slice(start + 1);
	const next = rest.search(/\n\tconst \w+ = useMutation\(|\n\treturn \{/);
	return rest.slice(0, next === -1 ? undefined : next);
}

describe('where the payment gate is asked', () => {
	const mutations = code('src/hooks/useChatMutations.tsx');

	it('the shared refusal throws whenever the gate blocks the action', () => {
		const refusal =
			'if (paymentGate.blocks(action)) throw new PaymentSwitchedOffError(paymentGate.state, action, FEE_TOKEN.symbol);';

		expect(hasStatement(mutations, refusal)).toBe(true);
		expect(hasStatement(mutations, 'const paymentGate = usePaymentGate();')).toBe(true);
	});

	it.each([
		['initiatePromptMutation', 'prompt'],
		['regenerateMutation', 'prompt'],
		['branchConversationMutation', 'branch'],
		['metadataUpdateMutation', 'metadata'],
	])('%s refuses before anything is sent when %s is switched off', (name, action) => {
		const body = mutationBody(mutations, name);
		const refusal = statementAt(body, `refuseIfSwitchedOff('${action}');`);
		expect(refusal, `${name} does not ask`).toBeGreaterThan(-1);
		// The call is built with prepareContractCall; the refusal has to come before it, and
		// before the session key is wrapped for the oracle.
		const built = body.indexOf('prepareContractCall(');
		expect(built, `${name} no longer builds its call with prepareContractCall`).toBeGreaterThan(-1);
		expect(refusal).toBeLessThan(built);
		const wrapped = body.indexOf('createEncryptedPayloads(');
		expect(wrapped, `${name} no longer wraps the key with createEncryptedPayloads`).toBeGreaterThan(
			-1,
		);
		expect(refusal).toBeLessThan(wrapped);
	});

	it.each(['cancelPromptMutation', 'processRefundMutation'])(
		'%s is never refused: getting money back stays possible',
		name => {
			const body = mutationBody(mutations, name);
			GATE_WORDS.forEach(word => expect(body.toLowerCase()).not.toContain(word.toLowerCase()));
		},
	);

	it('the composer is disabled while prompts are switched off', () => {
		const chat = code('src/features/chat/Chat.tsx');
		expect(hasStatement(chat, 'const paymentGate = usePaymentGate();')).toBe(true);
		expect(hasStatement(chat, "const arePromptsSwitchedOff = paymentGate.blocks('prompt');")).toBe(
			true,
		);
		['isDisabled', 'isInputDisabled'].forEach(name => {
			const expression = chat.match(new RegExp(`const ${name} =([^;]+);`))?.[1] ?? '';
			expect(isOperandOf(expression, 'arePromptsSwitchedOff'), name).toBe(true);
		});
	});

	it('the plan dialog refuses to submit, says why, and still lets a plan be revoked', () => {
		const dialog = code('src/features/usage/ManagePlanModal.tsx');
		expect(hasStatement(dialog, "const isPlanSwitchedOff = paymentGate.blocks('plan');")).toBe(
			true,
		);
		const submit = dialog.match(/type="submit"\s+disabled=\{([^}]+)\}/)?.[1] ?? '';
		expect(isOperandOf(submit, 'isPlanSwitchedOff')).toBe(true);
		// The dialog builds no call of its own: it sends through the plan hook, whose refusal
		// usePlanMutations.test.tsx drives through the real mutation under every verdict. This
		// only pins where that refusal stands, so a reader finds it where the test proves it.
		expect(dialog).toMatch(/\busePlanMutations\(/);
		expect(dialog).not.toContain('prepareContractCall(');
		const plans = code('src/features/usage/usePlanMutations.ts');
		const revokeAt = plans.indexOf('function useRevokePlanMutation(');
		const setPlanAt = plans.indexOf('function useSetPlanMutation(');
		expect(setPlanAt, 'useSetPlanMutation not found').toBeGreaterThan(-1);
		expect(revokeAt, 'useRevokePlanMutation not found').toBeGreaterThan(setPlanAt);
		const setPlan = plans.slice(setPlanAt, revokeAt);
		const refusal = statementAt(
			setPlan,
			"if (paymentGate.blocks('plan')) throw new PaymentSwitchedOffError(paymentGate.state, 'plan', FEE_TOKEN.symbol);",
		);
		expect(refusal, 'setting a plan does not refuse').toBeGreaterThan(-1);
		expect(refusal).toBeLessThan(setPlan.indexOf('approveAndSetLimit('));
		GATE_WORDS.forEach(word =>
			expect(plans.slice(revokeAt).toLowerCase()).not.toContain(word.toLowerCase()),
		);
		// Removing the approval again, from the notice a half-finished revoke shows, is taking
		// back a permission too: it stands after the revoke, so the check above covers it, and
		// the helpers both send through never mention the gate either.
		const clearAt = plans.indexOf('function useClearApprovalMutation(');
		expect(clearAt, 'useClearApprovalMutation not found after the revoke').toBeGreaterThan(
			revokeAt,
		);
		// The reads it and the revoke make (the approval left, whether a limit stands) live in
		// their own module, which never mentions the gate.
		const reads = code('src/features/usage/escrowReads.ts');
		[
			[plans, 'async function clearApproval('],
			[reads, 'export async function readEscrowAllowance('],
			[reads, 'export async function readLimitStands('],
		].forEach(([source, helper]) => {
			const at = source.indexOf(helper);
			expect(at, `${helper} not found`).toBeGreaterThan(-1);
			const body = source.slice(at, source.indexOf('\n}\n', at)).toLowerCase();
			GATE_WORDS.forEach(word => expect(body, helper).not.toContain(word.toLowerCase()));
		});
		GATE_WORDS.forEach(word => expect(reads.toLowerCase()).not.toContain(word.toLowerCase()));
		// The dashboard's notice of an approval left with no plan removes it through that same
		// mutation, is mounted where no plan is shown, and neither it nor its read asks the gate.
		const notice = code('src/features/usage/LeftoverApprovalNotice.tsx');
		expect(notice).toMatch(/\buseClearApprovalMutation\(\)/);
		expect(notice).not.toContain('prepareContractCall(');
		expect(code('src/features/onboarding/OnboardingFlow.tsx')).toContain(
			'<LeftoverApprovalNotice />',
		);
		[notice, code('src/features/usage/useLeftoverApproval.ts')].forEach(source =>
			GATE_WORDS.forEach(word => expect(source.toLowerCase()).not.toContain(word.toLowerCase())),
		);
		// Prompts can close while the approval is confirmed: the gate's current state is asked
		// again, and the limit is not built if it refuses now.
		const recheck = statementAt(
			setPlan,
			"if (paymentGate.blocksNow('plan')) throw new PaymentSwitchedOffError(paymentGate.stateNow(), 'plan', FEE_TOKEN.symbol);",
		);
		expect(recheck, 'the limit does not ask the gate again').toBeGreaterThan(-1);
		expect(
			hasStatement(
				setPlan,
				'await approveAndSetLimit(send, chain, contracts, plan, onStatus, refuseIfClosedNow);',
			),
		).toBe(true);
		const approveAt = plans.indexOf('async function approveAndSetLimit(');
		expect(approveAt, 'approveAndSetLimit not found').toBeGreaterThan(-1);
		const approve = plans.slice(approveAt, plans.indexOf('\n}\n', approveAt));
		const asked = statementAt(approve, 'beforeLimit();');
		expect(asked, 'the second transaction does not ask first').toBeGreaterThan(-1);
		expect(asked).toBeLessThan(approve.indexOf("'setSpendingLimit'"));
		expect(asked).toBeGreaterThan(approve.indexOf("'approve'"));
		// Before the check's first answer the approval is held too, in the mutation and in the
		// dialog; revoking is never held.
		const hold = statementAt(setPlan, 'if (isAwaitingFirstAnswer) throw new PlanHeldError();');
		expect(hold, 'setting a plan does not wait for the first answer').toBeGreaterThan(-1);
		expect(hold).toBeLessThan(setPlan.indexOf('approveAndSetLimit('));
		expect(plans.slice(revokeAt)).not.toContain('isAwaitingFirstAnswer');
		expect(hasStatement(dialog, 'const isAwaitingFirstAnswer = useIsAwaitingFirstAnswer();')).toBe(
			true,
		);
		expect(hasStatement(dialog, 'if (isPlanSwitchedOff || isAwaitingFirstAnswer) return;')).toBe(
			true,
		);
		expect(dialog).toContain('<PaymentsSwitchedOffBanner');
		const revoke = dialog.match(
			/<AlertDialogAction onClick=\{handleRevoke\} disabled=\{([^}]+)\}/,
		)?.[1];
		expect(revoke).toBeDefined();
		expect(revoke).not.toContain('isPlanSwitchedOff');
	});

	it.each([
		[
			'src/components/ai/message-actions.tsx',
			"const regenerateSwitchedOff = useSwitchedOffReason('prompt');",
		],
		[
			'src/components/ai/message-actions.tsx',
			"const branchSwitchedOff = useSwitchedOffReason('branch');",
		],
		[
			'src/components/ai/user-message-actions.tsx',
			"const editSwitchedOff = useSwitchedOffReason('prompt');",
		],
		[
			'src/components/ai/edit-prompt-input.tsx',
			"const saveSwitchedOff = useSwitchedOffReason('prompt');",
		],
		[
			'src/features/history/RenameConversationModal.tsx',
			"const renameSwitchedOff = useSwitchedOffReason('metadata', 'dialog');",
		],
		[
			'src/features/history/DeleteConversationDialog.tsx',
			"const deleteSwitchedOff = useSwitchedOffReason('metadata', 'dialog');",
		],
	])('%s asks whether its action is switched off: %s', (file, statement) => {
		expect(hasStatement(code(file), statement)).toBe(true);
	});

	it('the history list disables rename and delete while renames and deletes are switched off', () => {
		const history = code('src/features/history/History.tsx');
		expect(history).toContain('<ConversationActionsMenu');
		// The confirmation is its own dialog, which carries the banner and the switched-off state.
		expect(history).toContain('<DeleteConversationDialog');
		expect(history).not.toContain('<AlertDialogAction');
		expect(history).not.toContain('<DropdownMenuItem');

		const menu = code('src/features/history/ConversationActionsMenu.tsx');
		expect(hasStatement(menu, "const switchedOff = useSwitchedOffReason('metadata');")).toBe(true);
		// The switched-off reason comes first, so nothing else can hide it.
		expect(menu).toMatch(/^\t*const renameReason =\s*switchedOff \?\?/m);
		expect(menu).toMatch(/^\t*const deleteReason =\s*switchedOff \?\?/m);
		// Marked disabled for assistive technology but kept reachable by the arrow keys, so
		// the click handler is what refuses: it must do nothing while there is a reason.
		[
			['renameReason', 'onRename'],
			['deleteReason', 'onDelete'],
		].forEach(([reason, handler]) => {
			expect(hasStatement(menu, `aria-disabled={!!${reason}}`), reason).toBe(true);
			expect(
				hasStatement(menu, `onClick={e => (${reason} ? e.preventDefault() : ${handler}(e))}`),
				handler,
			).toBe(true);
		});
	});

	it('the cancel and refund buttons are never disabled by the gate', () => {
		const chat = code('src/features/chat/Chat.tsx');
		const cancel = disabledOf(chat, 'PromptInputCancel', 'onClick={handleCancelPrompt}');
		expect(isGatedByCheck(cancel)).toBe(false);

		// The chat hands the refund to the notice under the awaited answer, which holds the button.
		const marker = 'processRefundMutation.mutate(';
		expect(attributeOf(chat, 'SlowAnswerNotice', marker, 'isRefundPending')).toBe(
			'processRefundMutation.isPending',
		);
		expect(isGatedByCheck(attributeOf(chat, 'SlowAnswerNotice', marker, 'onRefund'))).toBe(false);

		const notice = code('src/features/chat/SlowAnswerNotice.tsx');
		expect(disabledOf(notice, 'Button', 'onClick={onRefund}')).toBe('isRefundPending');
		expect(isGatedByCheck(notice)).toBe(false);
	});

	// Whether the notice is shown at all must not depend on the gate either.
	it('the refund notice is shown whatever the gate says', () => {
		const chat = code('src/features/chat/Chat.tsx');
		expect(chat.split('<SlowAnswerNotice').length - 1, 'places the notice is shown').toBe(1);
		const condition = renderConditionOf(chat, 'SlowAnswerNotice');

		// The awaited answer is what decides, so what was read is the condition itself.
		expect(condition).toContain('isAiThinking');
		expect(isGatedByCheck(condition)).toBe(false);
	});

	// A modal dialog's backdrop hides the page banner, so each dialog for a paying action
	// mounts its own, outside any condition (the banner renders nothing while all is well).
	it.each([
		'src/features/usage/ManagePlanModal.tsx',
		'src/features/history/RenameConversationModal.tsx',
		'src/features/history/DeleteConversationDialog.tsx',
	])('%s carries the banner itself', file => {
		const dialog = code(file);
		expect(dialog).toMatch(/\n\t+<PaymentsSwitchedOffBanner /);
		expect(dialog).not.toMatch(/&&\s*<PaymentsSwitchedOffBanner/);
	});

	it('the banner is mounted once for every page, outside any condition', () => {
		const layout = code('src/layouts/MainLayout.tsx');
		expect(layout).toMatch(/\n\t+<PaymentsSwitchedOffBanner /);
		expect(layout).not.toMatch(/&&\s*<PaymentsSwitchedOffBanner/);
	});
});

describe('one place decides', () => {
	const SRC = path.resolve(E2E_DIR, '..', 'src');
	const appFiles = sourceFiles(SRC, f => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));
	const filesCalling = (pattern: RegExp) =>
		appFiles.filter(f => pattern.test(stripComments(readFileSync(path.join(SRC, f), 'utf8'))));

	// A control or mutation that read one source directly would decide on part of the facts.
	// A call, not the hook's own declaration.
	it.each([
		['the fee token check', /(?<!function )\buseFeeTokenCheck\(\)/],
		['the prompts switch', /(?<!function )\busePromptsSwitch\(\)/],
		['the oracle key check', /(?<!function )\buseOracleKeyCheck\(\)/],
		['the current state of the prompts switch', /(?<!function )\breadPromptsSwitchNow\(/],
	])('only the payment gate reads %s', (_, pattern) => {
		expect(filesCalling(pattern)).toEqual([path.join('hooks', 'usePaymentGate.ts')]);
	});

	it('only the gate and the check itself weigh a verdict', () => {
		expect(filesCalling(/\bblocksAction\(/).sort()).toEqual(
			[
				path.join('hooks', 'useFeeTokenCheck.ts'),
				path.join('lib', 'feeTokenCheck.ts'),
				path.join('lib', 'paymentGate.ts'),
			].sort(),
		);
	});

	it('only the gate and the check itself weigh an oracle key verdict', () => {
		expect(filesCalling(/\boracleKeyBlocks\(/).sort()).toEqual(
			[path.join('lib', 'oracleKeyCheck.ts'), path.join('lib', 'paymentGate.ts')].sort(),
		);
	});

	it('the old banner and the old refusal are gone', () => {
		expect(filesCalling(/FeeTokenMismatchBanner|FeeTokenBlockedError/)).toEqual([]);
	});
});

describe('how the guard reads the button that sends a refund', () => {
	const refundButton = (disabled: string) =>
		`<Button\n\tonClick={() =>\n\t\tlastMessage?.id && processRefundMutation.mutate({ id: 1 })\n\t}\n\t${disabled}\n>\n\tRequest refund\n</Button>`;
	const marker = 'processRefundMutation.mutate(';

	it('reads the disabled of the button that sends, not of an element before it', () => {
		const source = `<Input disabled={isWrong} />\n${refundButton(
			'disabled={processRefundMutation.isPending}',
		)}`;

		expect(disabledOf(source, 'Button', marker)).toBe('processRefundMutation.isPending');
	});

	it('does not read the disabled of an element after the button that sends', () => {
		const source = `${refundButton(
			'variant="outline"',
		)}\n<Button disabled={isRefundSwitchedOff}>Other</Button>`;

		expect(() => disabledOf(source, 'Button', marker)).toThrow();
	});

	it('fails on a switched-off flag in the refund button', () => {
		const source = refundButton(
			'disabled={processRefundMutation.isPending || isRefundSwitchedOff}',
		);

		expect(isGatedByCheck(disabledOf(source, 'Button', marker))).toBe(true);
	});

	it('reads another attribute of the element that is handed the refund', () => {
		const source = `<Notice onRefund={() => ${marker}{ id: 1 })} isRefundPending={isRefundSwitchedOff} />`;

		const pending = attributeOf(source, 'Notice', marker, 'isRefundPending');
		expect(isGatedByCheck(pending)).toBe(true);
		expect(() => attributeOf(source, 'Notice', marker, 'isPending')).toThrow(/no isPending/);
	});

	it('does not count a marker that starts right after the tag closes as inside it', () => {
		const source = `<Button disabled={isRefundSwitchedOff}>${marker}{ id: 1 })</Button>`;

		expect(() => disabledOf(source, 'Button', marker)).toThrow(/not inside/);
	});

	it.each([
		['a > in a quoted attribute', 'label="a > b"'],
		['a brace in a quoted attribute', "title='{'"],
	])('reads past %s', (_, attribute) => {
		const source = `<Button ${attribute} onClick={() => ${marker}{ id: 1 })} disabled={processRefundMutation.isPending}>`;

		expect(disabledOf(source, 'Button', marker)).toBe('processRefundMutation.isPending');
	});

	it('fails when the button cannot be found', () => {
		expect(() => disabledOf('<Button disabled={x}>Refund</Button>', 'Button', marker)).toThrow();
		expect(() => disabledOf(`<Link onClick={() => ${marker})} />`, 'Button', marker)).toThrow();
	});
});

describe('how the guard reads what decides whether the refund notice is shown', () => {
	const NOTICE = '(\n\t<SlowAnswerNotice createdAt={message.createdAt} />\n)';
	/** The chat around it: the component reads the gate, for its composer. */
	const inChat = (turn: string) =>
		`function Chat() {\n\tconst off = paymentGate.blocks('prompt');\n\treturn (\n<Log>{messages.map(message => {\nif (message.isUser) {\nreturn null;\n}\nreturn (<div className="turn">${turn}</div>);\n})}</Log>);\n}`;
	const isGated = (turn: string) =>
		isGatedByCheck(renderConditionOf(inChat(turn), 'SlowAnswerNotice'));

	it.each([
		['plain', `{isAiThinking && !view?.answer && ${NOTICE}}`],
		['with a nested brace', `{isAiThinking && isShown({ id: message.id }) && ${NOTICE}}`],
		['inside another', `{isAiThinking && (<div>{message.createdAt && ${NOTICE}}</div>)}`],
	])('passes a condition that does not ask the gate: %s', (_, turn) => {
		expect(isGated(turn)).toBe(false);
	});

	it.each([
		['alone', `{!arePromptsSwitchedOff && ${NOTICE}}`],
		['before a nested brace', `{!paymentGate.blocks('prompt') && isShown({ id }) && ${NOTICE}}`],
		['inside a nested brace', `{isShown({ off: arePromptsSwitchedOff }) && ${NOTICE}}`],
		['in an enclosing condition', `{!arePromptsSwitchedOff && (<div>{isSlow && ${NOTICE}}</div>)}`],
		[
			'around a block',
			`{!arePromptsSwitchedOff && rows.map(row => { return isSlow && ${NOTICE}; })}`,
		],
		['in a ternary', `{arePromptsSwitchedOff ? null : ${NOTICE}}`],
	])('fails a condition that asks the gate: %s', (_, turn) => {
		expect(isGated(turn)).toBe(true);
	});

	it('fails when the notice cannot be found', () => {
		expect(() => renderConditionOf(inChat('{isSlow && <Other />}'), 'SlowAnswerNotice')).toThrow();
	});
});

describe('the gate guard itself', () => {
	const refusal = "refuseIfSwitchedOff('prompt');";
	const flag = "const isPlanSwitchedOff = paymentGate.blocks('plan');";

	it('finds a refusal that stands as its own statement', () => {
		expect(hasStatement(`\t\t\t${refusal}\n\t\t\tconst chain = 1;`, refusal)).toBe(true);
	});

	it.each([
		['a line comment', `\t\t\t// ${refusal}`],
		['a block comment', `\t\t\t/* ${refusal} */`],
		['a comment spanning lines', `\t\t\t/*\n\t\t\t${refusal}\n\t\t\t*/`],
	])('does not count a refusal inside %s', (_, source) => {
		expect(hasStatement(source, refusal)).toBe(false);
	});

	it('does not count a refusal behind a condition', () => {
		expect(hasStatement(`\t\t\tif (false) ${refusal}`, refusal)).toBe(false);
	});

	it.each([
		['a trailing condition', "const isPlanSwitchedOff = paymentGate.blocks('plan') && false;"],
		['a leading condition', "const isPlanSwitchedOff = false && paymentGate.blocks('plan');"],
		['a fallback', "const isPlanSwitchedOff = paymentGate.blocks('plan') || null;"],
	])('refuses a flag with %s', (_, line) => {
		expect(hasStatement(`\t${line}\n`, flag)).toBe(false);
	});

	it('accepts a statement the formatter wrapped over two lines', () => {
		const thrown = 'if (blocked) throw new PaymentSwitchedOffError(state, action, symbol);';

		expect(
			hasStatement(
				'\t\tif (blocked)\n\t\t\tthrow new PaymentSwitchedOffError(state, action, symbol);',
				thrown,
			),
		).toBe(true);
		expect(
			hasStatement(
				'\t\tif (blocked)\n\t\t\tthrow new PaymentSwitchedOffError(state, action, symbol) && 0;',
				thrown,
			),
		).toBe(false);
	});

	it('accepts the flag as written', () => {
		expect(hasStatement(`\t${flag}\n`, flag)).toBe(true);
	});

	it('counts a flag only as a condition of its own, not inside another', () => {
		const name = 'arePromptsSwitchedOff';

		expect(isOperandOf(`\n\t\tisProcessing ||\n\t\t${name}`, name)).toBe(true);
		expect(isOperandOf(`\n\t\tisProcessing ||\n\t\t(${name} && false)`, name)).toBe(false);
		expect(isOperandOf(`\n\t\tisProcessing ||\n\t\t!${name}`, name)).toBe(false);
	});
});
