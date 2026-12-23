import type { ComponentProps } from 'react';

import { Toaster as SonnerToaster, toast } from 'sonner';

import { useTheme } from '@/components/ThemeProvider';

export { toast };

export function Toaster(props: ComponentProps<typeof SonnerToaster>) {
	const { theme } = useTheme();
	return (
		<SonnerToaster
			theme={theme as 'light' | 'dark' | 'system'}
			className="toaster group"
			toastOptions={{
				classNames: {
					toast:
						'group toast group-[.toaster]:border-border group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:shadow-lg',
					description: 'group-[.toast]:text-muted-foreground',
					actionButton: 'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
					cancelButton: 'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
				},
			}}
			{...props}
		/>
	);
}
