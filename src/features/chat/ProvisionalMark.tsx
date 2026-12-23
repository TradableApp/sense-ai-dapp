import { type MouseEvent, useId, useRef, useState } from 'react';

import { ClockIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

const TITLE = 'Not yet confirmed';
// The oracle sends the answer only once its transaction is mined, so what is awaited is this
// device receiving the saved copy, not the answer being recorded.
const EXPLANATION =
	"You're reading this answer live, as the AI wrote it. The saved copy, recorded on the blockchain, is on its way to your encrypted history and usually replaces this one within a few seconds.";

/**
 * Says the answer above it is provisional: a clock where the stored answer's actions will be, the
 * size of one of them. Its explanation shows on hover and focus, as any tooltip's does, and on a
 * press, since a touch screen has no hover; Escape, a press elsewhere or leaving it closes it.
 */
export default function ProvisionalMark() {
	const explanationId = useId();
	const [isOpen, setIsOpen] = useState(false);
	const markRef = useRef<HTMLButtonElement>(null);
	// The tooltip closes itself when its trigger is pressed. A press is what opens this one, so
	// while one is under way it is not closed.
	const isPressedRef = useRef(false);

	const handleOpenChange = (open: boolean) => {
		if (!open && isPressedRef.current) return;
		setIsOpen(open);
	};
	const endPress = () => {
		isPressedRef.current = false;
	};
	const handleClick = (event: MouseEvent) => {
		// Keeps the tooltip's own click handler, which closes it, from running.
		event.preventDefault();
		endPress();
		setIsOpen(true);
	};

	return (
		<>
			<TooltipProvider>
				<Tooltip open={isOpen} onOpenChange={handleOpenChange} delayDuration={100}>
					<TooltipTrigger
						asChild
						onPointerDown={event => {
							// Only a press that a click follows: any other opens the browser's own menu.
							isPressedRef.current = event.button === 0 && !event.ctrlKey;
						}}
						onPointerLeave={endPress}
						onPointerCancel={endPress}
						onClick={handleClick}
					>
						<Button
							ref={markRef}
							type="button"
							variant="ghost"
							size="icon"
							data-testid="live-provisional-mark"
							aria-label={TITLE}
							aria-describedby={explanationId}
							// The row scrolls sideways, so it cuts off a ring drawn outside the button.
							className="size-7 text-muted-foreground shrink-0 focus-visible:ring-inset focus-visible:ring-offset-0 [&_svg]:size-3.5"
						>
							<ClockIcon aria-hidden className="animate-pulse motion-reduce:animate-none" />
						</Button>
					</TooltipTrigger>
					<TooltipContent
						side="bottom"
						align="start"
						collisionPadding={8}
						className="w-64 max-w-[calc(100vw-1rem)] space-y-1 text-xs motion-reduce:animate-none motion-reduce:data-[state=closed]:animate-none"
						onPointerDownOutside={event => {
							// A press on the mark itself is not a press elsewhere.
							if (markRef.current?.contains(event.target as Node)) event.preventDefault();
						}}
					>
						<p className="font-medium">{TITLE}</p>
						<p className="text-muted-foreground">{EXPLANATION}</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
			{/* The description while the tooltip is closed too; hidden, so it is not read twice. */}
			<span id={explanationId} hidden>
				{EXPLANATION}
			</span>
		</>
	);
}
