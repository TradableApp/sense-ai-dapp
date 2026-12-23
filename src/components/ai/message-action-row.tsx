import type { ReactNode } from 'react';

/**
 * The row under an answer: its actions, or the mark of a provisional one. One row for both, so
 * the actions take the mark's place without moving anything.
 */
export default function MessageActionRow({ children }: { children: ReactNode }) {
	return (
		<div className="-mt-3 ml-0 md:ml-10 flex items-center gap-2 overflow-x-auto">{children}</div>
	);
}
