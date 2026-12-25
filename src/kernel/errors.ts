export { renderErrorCard, renderMissingCard } from './system-ui/error-card';

export function guard(label: string, fn: () => void): void {
	try {
		fn();
	} catch (err) {
		console.error(`[space-runtime] ${label}`, err);
	}
}
