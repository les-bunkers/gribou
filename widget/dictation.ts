// Dictation: record the microphone, show the voice as a live waveform, hand the
// clip to the server for transcription, give the text back to the composer.
// The audio is never stored: it goes to POST /api/transcribe and is dropped.

export interface Dictation {
	/** the recording bar; the composer shows it in place of its text field while `busy()` */
	el: HTMLElement;
	busy(): boolean;
	start(): Promise<void>;
	cancel(): void;
}

type State = 'idle' | 'asking' | 'recording' | 'sending';
/** What `transcribe` rejects with when the server has no speech-to-text (local mode, for one). */
export const DICTATION_OFF = 'dictation-off';
const MAX_SECONDS = 180;
const X_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';
const OK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

export function createDictation(o: {
	/** uploads the clip; resolves to its text, '' for silence, null on failure; rejects with DICTATION_OFF */
	transcribe(clip: Blob): Promise<string | null>;
	onText(text: string): void;
	/** recording started, stopped, or the bar's message changed */
	onChange(): void;
}): Dictation {
	const el = document.createElement('div');
	el.className = 'dict';
	el.hidden = true;
	el.innerHTML = `
		<button type="button" class="dict-btn dict-x" aria-label="Cancel dictation" title="Cancel">${X_SVG}</button>
		<canvas class="dict-wave" aria-hidden="true"></canvas>
		<span class="dict-msg" role="status"></span>
		<span class="dict-time" role="timer" aria-label="Recording time">0:00</span>
		<button type="button" class="dict-btn dict-ok" aria-label="Finish dictation" title="Done">${OK_SVG}</button>`;
	const wave = el.querySelector('.dict-wave') as HTMLCanvasElement;
	const msg = el.querySelector('.dict-msg') as HTMLElement;
	const time = el.querySelector('.dict-time') as HTMLElement;

	let state: State = 'idle';
	let stream: MediaStream | null = null;
	let recorder: MediaRecorder | null = null;
	let audio: AudioContext | null = null;
	let analyser: AnalyserNode | null = null;
	let chunks: Blob[] = [];
	let levels: number[] = [];
	let startedAt = 0;
	let frame = 0;
	let lastSample = 0;
	let keep = false;
	let msgTimer: ReturnType<typeof setTimeout> | undefined;

	function show(next: State, message = ''): void {
		state = next;
		el.hidden = next === 'idle' && !message;
		el.dataset.state = message && next === 'idle' ? 'note' : next;
		msg.textContent = message;
		o.onChange();
	}

	// A short notice in the bar (mic blocked, nothing heard), then back to the text field.
	function note(message: string): void {
		show('idle', message);
		clearTimeout(msgTimer);
		msgTimer = setTimeout(() => { if (state === 'idle') show('idle'); }, 3200);
	}

	function release(): void {
		cancelAnimationFrame(frame);
		stream?.getTracks().forEach((t) => t.stop());
		stream = null;
		recorder = null;
		analyser = null;
		void audio?.close().catch(() => { /* already closed */ });
		audio = null;
	}

	function draw(): void {
		frame = requestAnimationFrame(draw);
		const now = performance.now();
		const seconds = (now - startedAt) / 1000;
		time.textContent = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
		if (seconds >= MAX_SECONDS) { finish(true); return; }
		if (analyser && now - lastSample >= 45) {
			lastSample = now;
			const data = new Uint8Array(analyser.fftSize);
			analyser.getByteTimeDomainData(data);
			let sum = 0;
			for (const v of data) sum += ((v - 128) / 128) ** 2;
			// RMS, lifted so ordinary speech fills the bar without clipping shouts.
			levels.push(Math.min(1, Math.sqrt(sum / data.length) * 3.2));
		}
		const dpr = Math.min(2, devicePixelRatio || 1);
		const w = wave.clientWidth, h = wave.clientHeight;
		if (!w || !h) return;
		if (wave.width !== Math.round(w * dpr)) { wave.width = Math.round(w * dpr); wave.height = Math.round(h * dpr); }
		const g = wave.getContext('2d');
		if (!g) return;
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		g.fillStyle = getComputedStyle(wave).color;
		const step = 4, count = Math.floor(w / step);
		if (levels.length > count) levels = levels.slice(-count);
		// Newest level on the right; quiet stretches stay as a row of dots.
		for (let i = 0; i < count; i++) {
			const level = levels[levels.length - count + i] ?? 0;
			const bar = Math.max(2, level * (h - 4));
			g.globalAlpha = level > 0.04 ? 1 : 0.38;
			if (typeof g.roundRect === 'function') {
				g.beginPath();
				g.roundRect(i * step, (h - bar) / 2, 2, bar, 1);
				g.fill();
			} else g.fillRect(i * step, (h - bar) / 2, 2, bar);
		}
	}

	function finish(send: boolean): void {
		if (state !== 'recording' || !recorder) return;
		keep = send;
		try { recorder.stop(); } catch { release(); show('idle'); }
	}

	async function start(): Promise<void> {
		if (state !== 'idle') return;
		clearTimeout(msgTimer);
		if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
			note('Dictation needs a browser with microphone recording.');
			return;
		}
		show('asking');
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
		} catch (e) {
			const name = (e as DOMException).name;
			note(name === 'NotFoundError' ? 'No microphone found.' : 'Microphone blocked. Allow it for this site to dictate.');
			return;
		}
		// Cancelled while the permission prompt was up.
		if ((state as string) !== 'asking') { stream.getTracks().forEach((t) => t.stop()); stream = null; return; }
		const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
			.find((m) => MediaRecorder.isTypeSupported(m));
		try {
			recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32_000 } : undefined);
		} catch {
			release();
			note('Dictation is not available in this browser.');
			return;
		}
		chunks = [];
		levels = [];
		keep = false;
		recorder.addEventListener('dataavailable', (e) => { if (e.data.size) chunks.push(e.data); });
		recorder.addEventListener('stop', () => {
			const clip = new Blob(chunks, { type: recorder?.mimeType || mime || 'audio/webm' });
			const seconds = (performance.now() - startedAt) / 1000;
			release();
			chunks = [];
			if (!keep) { show('idle'); return; }
			if (seconds < 0.5 || !clip.size) { note('Too short. Hold on a little longer.'); return; }
			show('sending', 'Transcribing…');
			o.transcribe(clip).then((text) => {
				if (state !== 'sending') return;
				if (text === null) note('Could not transcribe. Try again.');
				else if (!text) note('Nothing heard.');
				else { show('idle'); o.onText(text); }
			}, (why) => {
				if (state === 'sending') note(why === DICTATION_OFF ? 'Dictation is not set up on this server.' : 'Could not transcribe. Try again.');
			});
		});
		try {
			audio = new AudioContext();
			analyser = audio.createAnalyser();
			analyser.fftSize = 1024;
			audio.createMediaStreamSource(stream).connect(analyser);
		} catch { analyser = null; /* no meter: the timer still shows it is recording */ }
		startedAt = performance.now();
		lastSample = 0;
		recorder.start(1000);
		show('recording');
		draw();
	}

	function cancel(): void {
		clearTimeout(msgTimer);
		if (state === 'recording') finish(false);
		else if (state !== 'idle' || !el.hidden) { release(); show('idle'); }
	}

	el.querySelector('.dict-x')?.addEventListener('click', cancel);
	el.querySelector('.dict-ok')?.addEventListener('click', () => finish(true));
	return { el, busy: () => state !== 'idle', start, cancel };
}
