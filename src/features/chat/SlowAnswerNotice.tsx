import { useEffect, useState } from 'react';

import { Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { type RefundNotice, refundNotice } from '@/lib/refund';

/** The longest the notice goes without reading the clock again, as timers can be held up. */
const LONGEST_WAIT_MS = 60_000;

/**
 * What is announced at each stage. It holds no changing number, so a screen reader is told
 * once when the line appears and once when the refund opens.
 */
const ANNOUNCEMENTS: Record<RefundNotice['stage'], string> = {
	none: '',
	waiting:
		'Taking longer than usual. Cancel is below, and a refund opens about an hour after sending.',
	refundable: 'No answer after an hour. A refund can be requested.',
};

/**
 * The notice for a prompt sent at `createdAt`, read again only when what it says changes: once
 * a minute until the last minute, then once a second. A page shown again reads it at once,
 * since its timers may not have run while it was hidden.
 */
function useRefundNotice(createdAt: number): RefundNotice {
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const update = () => {
			clearTimeout(timer);
			const at = Date.now();
			setNow(at);
			const { changesAt } = refundNotice(createdAt, at);
			if (changesAt === null) return;
			timer = setTimeout(update, Math.min(changesAt - at, LONGEST_WAIT_MS));
		};
		update();
		document.addEventListener('visibilitychange', update);
		return () => {
			clearTimeout(timer);
			document.removeEventListener('visibilitychange', update);
		};
	}, [createdAt]);

	return refundNotice(createdAt, now);
}

interface SlowAnswerNoticeProps {
	/** When the prompt was sent, in milliseconds. */
	createdAt: number;
	onRefund: () => void;
	isRefundPending: boolean;
}

/**
 * Under an awaited answer: nothing while the wait is usual, then when a refund can be claimed,
 * then the button that claims it. The conversation around it is a live region, so what is
 * visible says it is not announced (`aria-live="off"`), and the status beside it, always
 * mounted so that a change to it is announced, says the same without the number. The words say
 * where a cancel and a refund are and when, never that they will succeed: a paused fee token
 * refuses both, and the banner about that is what says so.
 */
export default function SlowAnswerNotice({
	createdAt,
	onRefund,
	isRefundPending,
}: SlowAnswerNoticeProps) {
	const notice = useRefundNotice(createdAt);

	return (
		<>
			<p role="status" className="sr-only">
				{ANNOUNCEMENTS[notice.stage]}
			</p>
			{notice.stage === 'waiting' && (
				<p
					aria-live="off"
					data-testid="slow-answer-line"
					className="ml-10 text-xs text-muted-foreground"
				>
					Taking longer than usual. Cancel is below, and a refund opens here in{' '}
					<span className="tabular-nums">{notice.timeLeft}</span>.
				</p>
			)}
			{notice.stage === 'refundable' && (
				<div
					aria-live="off"
					className="ml-10 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground"
				>
					<p>No answer after an hour.</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={onRefund}
						disabled={isRefundPending}
					>
						{isRefundPending && <Loader2 className="size-3 animate-spin mr-1" />}
						Request refund
					</Button>
				</div>
			)}
		</>
	);
}
