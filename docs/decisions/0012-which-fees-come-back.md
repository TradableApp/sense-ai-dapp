# 12. A prompt's fee is held by the escrow and can come back; a branch, rename or delete fee is paid to the treasury

**Status:** Accepted. Decision 3 is built in the oracle (2026-12-03): see "Update, 2026-12-03"
below, which replaces what decision 3 says is still to be built.
**Applies to:** cross-repo (`tokenized-ai-agent`'s `EVMAIAgentEscrow` and oracle, `sense-ai-dapp`,
operations)
**Date:** 2026-11-30
**Related:** [ADR-0010](0010-maximum-fee-and-cancellation-from-escrow.md) (the maximum fee and the
cancellation paid from the escrow)

## Context

`EVMAIAgentEscrow` takes a fee in one of two ways.

- **A prompt and a regeneration** (`initiatePrompt`, `initiateRegeneration`) open an escrow keyed
  by the answer id. The fee moves from the user's wallet to the escrow contract and is held
  there. It goes to the treasury only when the agent records the answer (`finalizePayment`).
  Until then the user can cancel the prompt (`cancelPrompt`, a few seconds after it was sent:
  the treasury is paid the cancellation fee, or the escrowed amount if that is lower, and the
  user the rest) or, an hour after it was sent, claim the whole fee back (`processRefund`).
- **A branch, a rename and a delete** (`initiateBranch`, `initiateMetadataUpdate`) pay the fee
  straight from the user's wallet to the treasury. No escrow is opened, so nothing on chain can
  return it.

So if the oracle never completes a prompt, the user gets the fee back on chain without anyone's
help. If it never completes a branch, a rename or a delete, the fee has been paid and the action
was not done, and the contracts offer no way back.

## Decision

1. **A prompt's or regeneration's fee comes back on chain.** It is held by the escrow, and the
   user can cancel the prompt or claim a refund. The dApp offers both and never switches them off:
   the payment gate, the fee token check, the prompts switch and the oracle key check do not ask
   about them.
2. **A branch, rename or delete fee does not.** It is paid to the treasury when the action is
   sent and is not refundable on chain. The dApp sends such an action only when the payment gate
   allows it (the fee token check, the prompts switch and the oracle key check) and with the fee
   it has just read as the maximum (ADR-0010). These checks make an action that is paid for and
   never done less likely; they do not make its fee refundable.
3. **For the $SENSE launch the remedy is an operator one.** Today, when the oracle gives up on a
   branch, rename or delete it has read, it raises an alert: a failure it does not retry names
   the event and its block, and a job whose retries are used up also names the transaction. A
   payload it cannot read is dropped as the sender's, with no alert for that event, and an event
   the oracle never reads raises none. The decision: every such alert is to name the
   transaction, and an operator is to be able to have the oracle read that event again. Both
   are to be built in the oracle's own change; until then the operator refunds the fee by hand.
4. **Holding these fees in escrow is planned as a contract upgrade**, to be made before a token
   with market value becomes the fee token.

## Consequences

- **Positive:** what the contracts guarantee is plain. Every fee held by the escrow can come back
  without the operator; the fees that cannot are named, and so is who acts when one is lost.
- **Negative:** until the upgrade, a branch, rename or delete that the oracle never completes
  depends on the operator to be put right, and the dApp cannot offer a refund for it.
- **Bounded for the launch:** $SENSE is a points token with no market value, so a fee lost this
  way costs points, not money. That is why the operator remedy is accepted for this launch and
  not for a fee token with market value.
- **Follow-up:** the upgrade changes the escrow's storage and its events, so the subgraph and the
  dApp's refund and stuck-request reads change with it. It gets its own decision record.

## Update, 2026-12-03

Decision 3 described the oracle as it was on the date above and what was to be built. It is
built (`tokenized-ai-agent`: `oracle/src/droppedRequestAlert.js`,
`oracle/scripts/rerun-dropped-request.js`; the procedure is section 10 of its
`docs/BASE_TESTNET_DEPLOY_RUNBOOK.md`):

- Every branch, rename or delete the oracle gives up on is logged and raises one alert that
  names the kind, the transaction, the log index, the conversation and a reason category. That
  now covers a payload the oracle cannot read. Alerts for unreadable payloads are bounded per
  hour, and the rest are listed in one hourly digest. No alert carries error text, a payload
  or a key.
- An operator can have the oracle read that event again, by its transaction and log index. The
  oracle reads the event from the chain itself and does not repeat an action its records or the
  chain show as done.
- An event the oracle never reads still raises no alert of its own. When the oracle cannot read
  its stored cursor, its alert says that branches, renames and deletes may have been missed and
  that no timeout refunds them.

Decisions 1, 2 and 4 stand as written. The operator still refunds by hand a fee whose action
cannot be done.
