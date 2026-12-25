export class EffectScope {
	private fns: Array<() => void> = [];
	private disposed = false;

	add(fn: () => void): void {
		if (this.disposed) {
			runSafely(fn);
			return;
		}
		this.fns.push(fn);
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (let i = this.fns.length - 1; i >= 0; i--) {
			runSafely(this.fns[i]!);
		}
		this.fns = [];
	}
}

function runSafely(fn: () => void): void {
	try {
		fn();
	} catch (err) {
		console.error('[space-runtime] effect cleanup failed', err);
	}
}
