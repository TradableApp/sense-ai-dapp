import { useState } from 'react';

import { createOrientationLocker } from '@/lib/orientationLock';

/**
 * The portrait lock for the app, called with the viewport's size on load and on every resize.
 * One locker per mounted app, kept across renders: a locker made anew forgets the screen class
 * it asked for and asks again on every resize, and each new lock aborts the one before it.
 */
export default function useOrientationLock(): (_width: number, _height: number) => void {
	const [applyOrientationLock] = useState(() => createOrientationLocker());
	return applyOrientationLock;
}
