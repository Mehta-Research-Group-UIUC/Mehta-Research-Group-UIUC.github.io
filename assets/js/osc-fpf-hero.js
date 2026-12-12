/*
	Coupled oscillator feedback particle filter (home page banner)
	--------------------------------------------------------------
	After Mehta & Meyn, "Functional role of synchronization: A mean-field control
	perspective", J. Systems Science and Complexity 38:313-337 (2025), Sec. 4.

	Hidden state   a phase theta(t) on the circle, drawn as a point going round the
	               rounded box:   d theta = w0 dt + sigma dB   (mod 2 pi)
	Observation    dZ = h(theta) dt + sigmaW dW,   h(theta) = cos(theta)
	               (the horizontal position of the point, with noise)
	Filter         N oscillators, each with its OWN natural frequency w_i drawn from
	               [w0 (1 - gamma), w0 (1 + gamma)], updated by the coupled oscillator FPF
	                   d theta_i = w_i dt + sigmaB dB_i
	                             + K(theta_i) o ( dZ - (h(theta_i) + h_hat)/2 dt )
	               The gain K = d phi / d theta solves Poisson's equation, approximated by
	               the Galerkin method with basis {cos, sin} (Ex. 4.1 of the paper):
	                   K(theta) = -k1 sin(theta) + k2 cos(theta),   A k = b / sigmaW^2
	               with A and b empirical averages over the particles (a 2x2 solve per step).
	               The Stratonovich product is implemented in Ito form, which adds
	               (sigmaW^2 / 2) K K' dt.

	The observations couple the oscillators: despite their different frequencies they
	fall into step with each other and with the hidden phase. That is synchronization
	doing a job, the point of the paper.

	Same markup as before (canvas #fpf-canvas, buttons #fpf-scatter and #fpf-pause), so
	it is a drop-in replacement for fpf-hero.js. Respects prefers-reduced-motion.
*/

(function () {
	'use strict';

	var canvas = document.getElementById('fpf-canvas');
	if (!canvas || !canvas.getContext) return;

	var ctx = canvas.getContext('2d');
	var hero = canvas.parentElement;
	var btnScatter = document.getElementById('fpf-scatter');
	var btnPause = document.getElementById('fpf-pause');
	var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	// --- Model (paper's Sec. 4.3, with a time scale that reads well on screen) ---
	var N = 300;                       // oscillators (the paper uses 1000)
	var w0 = 2 * Math.PI / 8;          // hidden phase: one lap of the box in about 8 s
	var gamma = 0.5;                   // filter frequencies uniform on w0 [1 - gamma, 1 + gamma]
	var sigma = 0.05;                  // process noise of the hidden phase
	var sigmaB = 0.1;                  // small process noise in each oscillator (paper: 0.1)
	var sigmaW = 0.35;                 // observation noise
	var dt = 0.01, stepsPerFrame = 2;

	// --- Box geometry (same rounded rectangle as the other banners) ----------
	var A = 2.4, B = 1, P = 6;
	var W = 0, H = 0, dpr = 1, cx = 0, cy = 0, S = 1;

	// --- State ---------------------------------------------------------------
	var theta = 0;                                   // hidden phase
	var th = new Float64Array(N), w = new Float64Array(N), lane = new Float64Array(N);
	var obs = [], pred = [];                         // scrolling traces (smoothed)
	var obsAcc = 0, obsN = 0, ySmooth = 0;
	var hHat = 0, r = 0, meanPhase = 0;
	var running = !reduceMotion, visible = true;

	function randn() {
		var u = 0, v = 0;
		while (u === 0) u = Math.random();
		while (v === 0) v = Math.random();
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
	}

	function wrap(a) { a %= 2 * Math.PI; return a < 0 ? a + 2 * Math.PI : a; }

	function init() {
		for (var i = 0; i < N; i++) {
			w[i] = w0 * (1 - gamma + 2 * gamma * Math.random());
			lane[i] = (Math.random() - 0.5) * 0.16;    // drawing only: spreads the dots across the track
		}
		scatter();
		theta = Math.random() * 2 * Math.PI;
	}

	function scatter() {
		for (var i = 0; i < N; i++) th[i] = Math.random() * 2 * Math.PI;
	}

	// One Euler step of the hidden model and of the coupled oscillator FPF
	function step() {
		var sq = Math.sqrt(dt);

		// hidden phase and its noisy observation increment
		theta = wrap(theta + w0 * dt + sigma * sq * randn());
		var dZ = Math.cos(theta) * dt + sigmaW * sq * randn();

		// empirical averages for the Galerkin system (basis cos, sin)
		var sc = 0, ss = 0, cs = 0, c = 0, s = 0, hc = 0, hs = 0, i;
		var cosv = new Float64Array(N), sinv = new Float64Array(N);
		for (i = 0; i < N; i++) {
			var ci = Math.cos(th[i]), si = Math.sin(th[i]);
			cosv[i] = ci; sinv[i] = si;
			c += ci; s += si;
			ss += si * si; sc += ci * ci; cs += si * ci;
		}
		c /= N; s /= N; ss /= N; sc /= N; cs /= N;
		hHat = c;                                       // h = cos
		for (i = 0; i < N; i++) {
			hc += (cosv[i] - hHat) * cosv[i];
			hs += (cosv[i] - hHat) * sinv[i];
		}
		hc /= N; hs /= N;

		// A k = b / sigmaW^2, with A = [[E sin^2, -E sin cos], [-E sin cos, E cos^2]]
		var a11 = ss, a12 = -cs, a22 = sc;
		var det = a11 * a22 - a12 * a12;
		var k1 = 0, k2 = 0;
		if (det > 1e-9) {
			var b1 = hc / (sigmaW * sigmaW), b2 = hs / (sigmaW * sigmaW);
			k1 = ( a22 * b1 - a12 * b2) / det;
			k2 = (-a12 * b1 + a11 * b2) / det;
		}

		// particle updates
		for (i = 0; i < N; i++) {
			var K = -k1 * sinv[i] + k2 * cosv[i];
			var Kp = -k1 * cosv[i] - k2 * sinv[i];      // dK / dtheta
			var innov = dZ - 0.5 * (cosv[i] + hHat) * dt;
			th[i] = wrap(th[i] + w[i] * dt + sigmaB * sq * randn() + K * innov
			             + 0.5 * sigmaW * sigmaW * K * Kp * dt);   // Stratonovich correction
		}

		// synchrony of the oscillators (Kuramoto order parameter) and their mean phase
		r = Math.sqrt(c * c + s * s);
		meanPhase = Math.atan2(s, c);

		// traces for the strip under the box: a lightly smoothed observation, and h_hat
		ySmooth += 0.06 * (dZ / dt - ySmooth);
		obsAcc += ySmooth; obsN++;
		if (obsN >= 4) {
			obs.unshift(obsAcc / obsN); pred.unshift(hHat);
			if (obs.length > 400) { obs.length = 400; pred.length = 400; }
			obsAcc = 0; obsN = 0;
		}
	}

	// --- Geometry --------------------------------------------------------------
	// point on the rounded box at phase t; off > 0 pushes outward from the track
	function pathPoint(t, off) {
		var c = Math.cos(t), s = Math.sin(t);
		var x = A * (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), 2 / P);
		var y = B * (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), 2 / P);
		var k = 1 + (off || 0);
		return [cx + S * x * k, cy - S * y * k];
	}

	function resize() {
		dpr = Math.min(window.devicePixelRatio || 1, 2);
		W = hero.clientWidth;
		H = hero.clientHeight;
		canvas.width = Math.round(W * dpr);
		canvas.height = Math.round(H * dpr);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		var wide = W > 736;
		A = wide ? 2.4 : 1.35;
		S = wide ? Math.min(W * 0.36 / A, H * 0.22 / B) : Math.min(W * 0.42 / A, H * 0.26 / B);
		cx = W * 0.5;
		cy = H * 0.46;
		hero.style.setProperty('--box-w', (2 * A * S) + 'px');
		hero.style.setProperty('--box-h', (2 * B * S) + 'px');
		draw(true);
	}

	// --- Drawing ---------------------------------------------------------------
	function draw(fresh) {
		if (fresh) {
			ctx.clearRect(0, 0, W, H);
		} else {
			ctx.globalCompositeOperation = 'destination-out';  // fade trails, keep the photo visible
			ctx.fillStyle = 'rgba(0, 0, 0, 0.25)';
			ctx.fillRect(0, 0, W, H);
			ctx.globalCompositeOperation = 'source-over';
		}

		// the track
		ctx.strokeStyle = 'rgba(255,255,255,0.12)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		for (var g = 0; g <= 240; g++) {
			var q = pathPoint(2 * Math.PI * g / 240, 0);
			if (g === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
		}
		ctx.stroke();

		// oscillators
		ctx.fillStyle = 'rgba(156, 195, 245, 0.85)';
		for (var i = 0; i < N; i++) {
			var p = pathPoint(th[i], lane[i]);
			ctx.fillRect(p[0] - 1.3, p[1] - 1.3, 2.6, 2.6);
		}

		// hidden phase
		var t = pathPoint(theta, 0);
		ctx.strokeStyle = '#FF5F05';
		ctx.lineWidth = 2.5;
		ctx.beginPath();
		ctx.arc(t[0], t[1], 7, 0, 2 * Math.PI);
		ctx.stroke();

		drawStrip();
	}

	// Strip under the box: noisy observation (orange) and the filter's prediction (blue)
	function drawStrip() {
		var x0 = cx - S * A, len = 2 * S * A;
		var mid = cy + S * B * 1.42, amp = Math.max(8, S * B * 0.16);
		ctx.clearRect(x0 - 4, mid - amp * 1.9, len + 8, amp * 3.8);

		ctx.strokeStyle = 'rgba(255,255,255,0.12)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		ctx.moveTo(x0, mid); ctx.lineTo(x0 + len, mid);
		ctx.stroke();

		var n = Math.min(obs.length, 400), dx = len / 400;
		function trace(arr, color, width) {
			ctx.strokeStyle = color;
			ctx.lineWidth = width;
			ctx.beginPath();
			for (var j = 0; j < n; j++) {
				var y = mid - amp * Math.max(-1.7, Math.min(1.7, arr[j]));
				var x = x0 + len - j * dx;
				if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
			}
			ctx.stroke();
		}
		trace(obs, 'rgba(255, 95, 5, 0.55)', 1.2);
		trace(pred, 'rgba(156, 195, 245, 0.95)', 2);

	}

	// --- Loop ----------------------------------------------------------------------
	function frame() {
		if (running && visible) {
			for (var k = 0; k < stepsPerFrame; k++) step();
			draw(false);
		}
		requestAnimationFrame(frame);
	}

	function stillFrame() {
		for (var k = 0; k < 4000; k++) step();      // run to steady state, then draw once
		draw(true);
	}

	// --- Interaction -------------------------------------------------------------------
	// Click: move the hidden phase to the clicked point's angle
	canvas.addEventListener('click', function (e) {
		var rect = canvas.getBoundingClientRect();
		var x = (e.clientX - rect.left - cx) / (S * A), y = -(e.clientY - rect.top - cy) / (S * B);
		if (Math.abs(x) > 1.6 || Math.abs(y) > 1.8) return;
		theta = wrap(Math.atan2(y, x));
		if (reduceMotion) stillFrame();
	});

	if (btnScatter) btnScatter.addEventListener('click', function () {
		scatter();
		if (reduceMotion) stillFrame();
	});

	if (btnPause) {
		if (reduceMotion) btnPause.hidden = true;
		btnPause.addEventListener('click', function () {
			running = !running;
			btnPause.textContent = running ? 'Pause' : 'Play';
			btnPause.setAttribute('aria-pressed', String(!running));
		});
	}

	if ('IntersectionObserver' in window) {
		new IntersectionObserver(function (en) { visible = en[0].isIntersecting; }).observe(hero);
	}
	window.addEventListener('resize', resize);

	// --- Go --------------------------------------------------------------------------------
	init();
	resize();
	if (reduceMotion) stillFrame();
	else requestAnimationFrame(frame);

})();
