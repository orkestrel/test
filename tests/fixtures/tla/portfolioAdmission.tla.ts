// Traces: src/browser/captures/Portfolio.ts:148-196

interface PortfolioAdmissionState {
	c1: 'idle' | 'pending' | 'done' | 'rejected'
	c2: 'idle' | 'pending' | 'done' | 'rejected'
	pending: 'no' | 'yes'
	observed: 'no' | 'yes'
	activePlacements: 0 | 1 | 2
	observedCount: 0 | 1 | 2
	pendingCleared: 'no' | 'yes'
	pendingAtEnd: 'no' | 'yes'
}

const state: PortfolioAdmissionState = {
	c1: 'idle',
	c2: 'idle',
	pending: 'no',
	observed: 'no',
	activePlacements: 0,
	observedCount: 0,
	pendingCleared: 'no',
	pendingAtEnd: 'no',
}

export function startC1(): void {
	if (state.c1 !== 'idle') return
	if (state.pending === 'yes' || state.observed === 'yes') {
		state.c1 = 'rejected'
		return
	}
	state.pending = 'yes'
	state.pendingCleared = 'no'
	state.c1 = 'pending'
	state.activePlacements = state.activePlacements === 0 ? 1 : 2
}

export function startC2(): void {
	if (state.c2 !== 'idle') return
	if (state.pending === 'yes' || state.observed === 'yes') {
		state.c2 = 'rejected'
		return
	}
	state.pending = 'yes'
	state.pendingCleared = 'no'
	state.c2 = 'pending'
	state.activePlacements = state.activePlacements === 0 ? 1 : 2
}

export function finishC1(): void {
	if (state.c1 !== 'pending') return
	state.c1 = 'done'
	state.activePlacements = state.activePlacements === 2 ? 1 : 0
	state.observed = 'yes'
	state.observedCount = state.observedCount === 0 ? 1 : 2
	state.pending = 'no'
	state.pendingCleared = 'yes'
	if (state.pendingCleared !== 'yes') state.pendingAtEnd = state.pending
}

export function finishC2(): void {
	if (state.c2 !== 'pending') return
	state.c2 = 'done'
	state.activePlacements = state.activePlacements === 2 ? 1 : 0
	state.observed = 'yes'
	state.observedCount = state.observedCount === 0 ? 1 : 2
	state.pending = 'no'
	state.pendingCleared = 'yes'
	if (state.pendingCleared !== 'yes') state.pendingAtEnd = state.pending
}

export function checkEndC1(): void {
	if (state.c1 !== 'done' || state.c2 === 'pending') return
	state.pendingAtEnd = state.pending
}

export function noConcurrentPlacement(): boolean {
	return state.activePlacements <= 1
}

export function observeAtMostOnce(): boolean {
	return state.observedCount <= 1
}

export function pendingClearedOnFinish(): boolean {
	return state.pendingAtEnd !== 'yes'
}
