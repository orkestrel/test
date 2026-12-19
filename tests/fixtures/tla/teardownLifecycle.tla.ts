// Traces: src/core/Teardown.ts:17-51

interface TeardownLifecycleState {
	first: 'idle' | 'active' | 'done' | 'failed'
	second: 'idle' | 'waiting' | 'active' | 'done'
	tail: 'free' | 'first' | 'second'
	active: 0 | 1 | 2
	firstRunning: 'no' | 'yes'
	firstFailed: 'no' | 'yes'
	secondStartedAt: 'none' | 'no' | 'yes'
	blockedAfterFail: 'no' | 'yes'
}

const state: TeardownLifecycleState = {
	first: 'idle',
	second: 'idle',
	tail: 'free',
	active: 0,
	firstRunning: 'no',
	firstFailed: 'no',
	secondStartedAt: 'none',
	blockedAfterFail: 'no',
}

export function startFirst(): void {
	if (state.first !== 'idle' || state.tail !== 'free') return
	state.first = 'active'
	state.tail = 'first'
	state.firstRunning = 'yes'
	state.active = state.active === 0 ? 1 : 2
}

export function callSecond(): void {
	if (state.second !== 'idle' || state.first === 'idle') return
	if (state.tail === 'first') {
		state.second = 'waiting'
		return
	}
	state.second = 'active'
	state.tail = 'second'
	state.secondStartedAt = state.firstRunning
	state.active = state.active === 0 ? 1 : 2
}

export function completeFirst(): void {
	if (state.first !== 'active') return
	state.first = 'done'
	state.firstRunning = 'no'
	state.active = state.active === 2 ? 1 : 0
	state.tail = 'free'
}

export function failFirst(): void {
	if (state.first !== 'active') return
	state.first = 'failed'
	state.firstFailed = 'yes'
	state.firstRunning = 'no'
	state.active = state.active === 2 ? 1 : 0
	state.tail = 'free'
}

export function startWaitingSecond(): void {
	if (state.second !== 'waiting') return
	if (state.tail !== 'free') return
	state.second = 'active'
	state.tail = 'second'
	state.secondStartedAt = state.firstRunning
	state.active = state.active === 0 ? 1 : 2
}

export function finishSecond(): void {
	if (state.second !== 'active') return
	state.second = 'done'
	state.active = state.active === 2 ? 1 : 0
	state.tail = 'free'
}

export function checkBlocked(): void {
	if (state.first !== 'failed' || state.second !== 'waiting') return
	if (state.tail === 'free') return
	state.blockedAfterFail = state.firstFailed
}

export function singleActiveDestroy(): boolean {
	return state.active <= 1
}

export function noEarlySecondDestroy(): boolean {
	return state.secondStartedAt !== 'yes'
}

export function nextWaveUnblockedAfterFailure(): boolean {
	return state.blockedAfterFail !== 'yes'
}
