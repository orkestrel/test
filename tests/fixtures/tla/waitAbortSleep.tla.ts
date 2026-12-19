// Traces: src/core/helpers.ts:210-231
// Traces: src/core/helpers.ts:383-405
// Traces: src/server/helpers.ts:650-671

interface WaitAbortSleepState {
	phase: 'idle' | 'sleeping' | 'cleaning' | 'done'
	signalAborted: 'no' | 'yes'
	abortedFlag: 'no' | 'yes'
	timerLive: 'no' | 'yes'
	timerCleared: 'no' | 'yes'
	listenerLive: 'no' | 'yes'
	listenerCleared: 'no' | 'yes'
	leakedTimer: 'no' | 'yes'
	leakedListener: 'no' | 'yes'
	fullSleepAfterAbort: 'no' | 'yes'
}

const state: WaitAbortSleepState = {
	phase: 'idle',
	signalAborted: 'no',
	abortedFlag: 'no',
	timerLive: 'no',
	timerCleared: 'no',
	listenerLive: 'no',
	listenerCleared: 'no',
	leakedTimer: 'no',
	leakedListener: 'no',
	fullSleepAfterAbort: 'no',
}

export function startSleep(): void {
	if (state.phase !== 'idle') return
	state.phase = 'sleeping'
	state.timerLive = 'yes'
	state.listenerLive = 'yes'
}

export function abortSignal(): void {
	if (state.signalAborted === 'yes') return
	state.signalAborted = 'yes'
	state.abortedFlag = 'yes'
}

export function wakeOnAbort(): void {
	if (state.phase !== 'sleeping' || state.signalAborted !== 'yes') return
	state.phase = 'cleaning'
}

export function finishFullSleep(): void {
	if (state.phase !== 'sleeping') return
	if (state.signalAborted === 'yes') return
	state.fullSleepAfterAbort = state.abortedFlag
	state.phase = 'cleaning'
}

export function clearTimer(): void {
	if (state.phase !== 'cleaning' || state.timerLive === 'no') return
	state.timerLive = 'no'
	state.timerCleared = 'yes'
}

export function clearListener(): void {
	if (state.phase !== 'cleaning' || state.listenerLive === 'no') return
	state.listenerLive = 'no'
	state.listenerCleared = 'yes'
}

export function finishCleanup(): void {
	if (state.phase !== 'cleaning') return
	if (state.timerCleared !== 'yes') return
	if (state.listenerCleared !== 'yes') return
	state.leakedTimer = state.timerLive
	state.leakedListener = state.listenerLive
	state.phase = 'done'
}

export function noLeakedTimer(): boolean {
	return state.leakedTimer !== 'yes'
}

export function noLeakedListener(): boolean {
	return state.leakedListener !== 'yes'
}

export function noFullSleepAfterAbort(): boolean {
	return state.fullSleepAfterAbort !== 'yes'
}
