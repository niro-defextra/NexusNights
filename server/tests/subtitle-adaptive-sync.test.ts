import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  correlateSpeechAndSubtitles,
  extractSpeechEnvelopeFromPcm,
  parseSubtitleIntervals,
  STANDARD_DRIFT_RATES,
} from '../src/subtitles/audio-sync';
import { scoreSubtitleResult } from '../src/subtitles/subtitle-ranking';
import {
  computeSnapOffset,
  computeTwoPointSync,
  evaluateCueTime,
  getSurroundingCues,
  parseVtt,
  stripSdhFromHtml,
} from '../../client/src/player/vtt';

/** Generate synthetic 8kHz mono 16-bit PCM with speech bursts at active intervals + low noise floor. */
function synthesizeSpeechPcm(
  durationSec: number,
  speechIntervals: Array<[number, number]>,
  sampleRate = 8000,
): Buffer {
  const totalSamples = Math.floor(durationSec * sampleRate);
  const buf = Buffer.alloc(totalSamples * 2);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const isSpeech = speechIntervals.some(([s, e]) => t >= s && t <= e);
    // Low noise bed + multi-harmonic syllabic speech burst around 320Hz / 780Hz
    const noise = Math.sin(i * 1.7) * 90;
    const vocal = isSpeech
      ? (Math.sin(2 * Math.PI * 320 * t) * 5500 + Math.sin(2 * Math.PI * 780 * t) * 2800) *
        (0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * t))
      : 0;
    const sample = Math.max(-32767, Math.min(32767, Math.round(noise + vocal)));
    buf.writeInt16LE(sample, i * 2);
  }
  return buf;
}

test('parseSubtitleIntervals filters non-dialogue SDH tags while preserving dialogue cues', () => {
  const vtt = [
    'WEBVTT',
    '',
    '00:00:02.000 --> 00:00:05.000',
    '[Dramatic Music]',
    '',
    '00:00:06.000 --> 00:00:08.500',
    'Hello there, how are you?',
    '',
    '00:00:10.000 --> 00:00:12.000',
    '♪ La la la ♪',
    '',
    '00:00:14.000 --> 00:00:17.000',
    'مرحباً بكم في الفيلم.',
    '',
    '00:00:19.000 --> 00:00:21.500',
    'Line three.',
    '',
    '00:00:23.000 --> 00:00:25.000',
    'Line four.',
    '',
    '00:00:26.000 --> 00:00:28.000',
    'Line five.',
    '',
    '00:00:29.000 --> 00:00:31.000',
    'Line six.',
    '',
    '00:00:32.000 --> 00:00:34.000',
    'Line seven.',
    '',
    '00:00:35.000 --> 00:00:37.000',
    'Line eight.',
  ].join('\n');

  const parsed = parseSubtitleIntervals(vtt);
  assert.equal(parsed.length, 8);
  assert.equal(parsed[0].start, 6);
});

test('PCM VAD + cross-correlation recovers positive and negative subtitle offsets', () => {
  const trueSpeech: Array<[number, number]> = [
    [10, 12.6],
    [16, 18.8],
    [22.5, 25.0],
    [31, 34.2],
    [40, 42.5],
    [48, 51.0],
  ];
  const pcm = synthesizeSpeechPcm(65, trueSpeech);
  const { envelope, speechRatio } = extractSpeechEnvelopeFromPcm(pcm);
  assert.ok(speechRatio > 0.15 && speechRatio < 0.45, `unexpected speechRatio=${speechRatio}`);

  // Case A: subtitles appear +4.2s late relative to audio -> offsetSec should recover ~ +4.2s
  const lateCues = trueSpeech.map(([s, e]) => ({ start: s + 4.2, end: e + 4.2, dialogue: true }));
  const resLate = correlateSpeechAndSubtitles(envelope, 0, lateCues, {
    maxLagSec: 15,
    testDriftRates: [1],
  });
  assert.ok(Math.abs(resLate.offsetSec - 4.2) <= 0.2, `expected +4.2s, got ${resLate.offsetSec}`);
  assert.ok(resLate.confidence >= 45, `low confidence: ${resLate.confidence}`);

  // Case B: subtitles appear -3.6s early relative to audio -> offsetSec should recover ~ -3.6s
  const earlyCues = trueSpeech.map(([s, e]) => ({ start: s - 3.6, end: e - 3.6, dialogue: true }));
  const resEarly = correlateSpeechAndSubtitles(envelope, 0, earlyCues, {
    maxLagSec: 15,
    testDriftRates: [1],
  });
  assert.ok(Math.abs(resEarly.offsetSec - -3.6) <= 0.2, `expected -3.6s, got ${resEarly.offsetSec}`);
});

test('correlateSpeechAndSubtitles identifies 25fps -> 23.976fps progressive framerate drift', () => {
  // Audio plays from t = 1800s..1860s; cues were timed at 25fps (compressed relative to 23.976fps)
  const windowStart = 1800;
  const palToNtsc = STANDARD_DRIFT_RATES.find((r) => r.id === '25to23')!.rate; // ~0.95904
  const localSpeech: Array<[number, number]> = [
    [6, 9],
    [14, 17],
    [24, 27.5],
    [35, 38],
    [44, 47.5],
    [52, 55],
  ];
  const pcm = synthesizeSpeechPcm(60, localSpeech);
  const { envelope } = extractSpeechEnvelopeFromPcm(pcm);

  // Place cues far into the file scaled by palToNtsc + constant offset +1.5s
  const cues = localSpeech.map(([s, e]) => {
    const vStart = windowStart + s;
    const vEnd = windowStart + e;
    return {
      start: vStart * palToNtsc + 1.5,
      end: vEnd * palToNtsc + 1.5,
      dialogue: true,
    };
  });

  const res = correlateSpeechAndSubtitles(envelope, windowStart, cues, { maxLagSec: 20 });
  assert.ok(Math.abs(res.driftRate - palToNtsc) < 0.001, `expected rate ~${palToNtsc}, got ${res.driftRate}`);
  assert.ok(Math.abs(res.offsetSec - 1.5) <= 0.25, `expected offset ~1.5, got ${res.offsetSec}`);
  assert.equal(res.presetHint, '25→23.976');
});

test('two-point adaptive regression computes exact slope & offset and snaps lines accurately', () => {
  const rate25to23 = (24000 / 1001) / 25;
  const trueOffset = 2.4;

  // True mapping: subTime = videoTime * rate25to23 + trueOffset
  const anchorA = {
    videoTime: 120,
    cueStart: 120 * rate25to23 + trueOffset - 0.05,
    cueText: 'First line',
  };
  const anchorB = {
    videoTime: 2400,
    cueStart: 2400 * rate25to23 + trueOffset - 0.05,
    cueText: 'Late line',
  };

  const cal = computeTwoPointSync(anchorA, anchorB);
  assert.equal(cal.ok, true);
  assert.ok(Math.abs(cal.driftRate - rate25to23) < 0.0003);
  assert.ok(Math.abs(cal.offsetSec - trueOffset) <= 0.15);
  assert.equal(cal.matchedPreset?.id, '25to23');

  // Verify cue time evaluation at midpoint t=1200 matches affine law
  const midLookup = evaluateCueTime(1200, cal.offsetSec, cal.driftRate);
  assert.ok(Math.abs(midLookup - (1200 * rate25to23 + trueOffset)) < 0.25);

  // Verify separation guard rejects closely-spaced points
  const tooClose = computeTwoPointSync(anchorA, { ...anchorA, videoTime: anchorA.videoTime + 8, cueStart: anchorA.cueStart + 8 });
  assert.equal(tooClose.ok, false);
  assert.equal(tooClose.reason, 'too_close');
});

test('client cue helpers handle SDH cleanup, snapping, surrounding cues, and release-hint ranking', () => {
  const cleaned = stripSdhFromHtml('[Suspenseful music]<br><i>We need to go.</i> (panting)');
  assert.equal(cleaned, '<i>We need to go.</i>');

  const cues = parseVtt(
    'WEBVTT\n\n00:00:10.000 --> 00:00:12.000\nOne\n\n00:00:15.000 --> 00:00:18.000\nTwo\n\n00:00:22.000 --> 00:00:24.000\nThree',
  );
  const around = getSurroundingCues(cues, 16, 1, 1);
  assert.equal(around.activeIndex, 1);
  assert.equal(around.items.length, 3);

  const snapped = computeSnapOffset(cues[1], 19, 1);
  assert.equal(snapped, -3.95);

  const webdlSub = scoreSubtitleResult(
    {
      id: '1',
      language: 'ar',
      languageName: 'Arabic',
      fileName: 'Movie.2026.1080p.WEB-DL.DDP5.1.H264.srt',
      downloadCount: 50,
      rating: 8,
      hearingImpaired: false,
      movieHashMatch: false,
    },
    '4KHDHub 1080p WEB-DL',
  );
  const camSub = scoreSubtitleResult(
    {
      id: '2',
      language: 'ar',
      languageName: 'Arabic',
      fileName: 'Movie.2026.HDCAM.srt',
      downloadCount: 50,
      rating: 8,
      hearingImpaired: false,
      movieHashMatch: false,
    },
    '4KHDHub 1080p WEB-DL',
  );
  assert.ok(webdlSub.syncScore > camSub.syncScore + 40);
});
