import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gramsToLbs,
  humanizeExerciseName,
  parseGarmlinkExerciseSets,
  summarizeStrengthHistory,
} from './watchData';
import {
  buildLlmProviderTargets,
  buildStrengthPrompt,
  callMultiProviderLlm,
  classifySplitBias,
} from '../../server';

test('gramsToLbs and humanizeExerciseName convert Garmin values accurately', () => {
  assert.equal(gramsToLbs(null), 0);
  assert.equal(gramsToLbs(0), 0);
  assert.equal(gramsToLbs(-500), 0);
  assert.equal(gramsToLbs(453.592), 1);
  assert.equal(gramsToLbs(11340), 25);
  assert.equal(gramsToLbs(22680), 50);

  assert.equal(humanizeExerciseName('DUMBBELL_BENCH_PRESS'), 'Dumbbell Bench Press');
  assert.equal(humanizeExerciseName('PUSH_UP'), 'Push Up');
  assert.equal(humanizeExerciseName(''), 'Strength Exercise');
});

test('parseGarmlinkExerciseSets keeps only ACTIVE sets and converts gram weights to lbs', () => {
  const payload = {
    sets: {
      exerciseSets: [
        {
          setType: 'ACTIVE',
          weight: 22680,
          repetitionCount: 10,
          duration: 38,
          exercises: [{ name: 'DUMBBELL_BENCH_PRESS' }],
        },
        {
          setType: 'REST',
          weight: 0,
          duration: 60,
          exercises: [],
        },
        {
          setType: 'ACTIVE',
          weight: 0,
          repetitionCount: 15,
          duration: 32,
          exercises: [{ name: 'PUSH_UP' }],
        },
        {
          setType: 'ACTIVE',
          weight: null,
          duration: 45,
          exercises: [{ category: 'PLANK' }],
        },
      ],
    },
  };

  const parsed = parseGarmlinkExerciseSets(payload);
  assert.equal(parsed.length, 3);
  assert.deepEqual(parsed[0], {
    exercise: 'Dumbbell Bench Press',
    set_number: 1,
    reps: 10,
    weight_lbs: 50,
    duration_s: 38,
  });
  assert.deepEqual(parsed[1], {
    exercise: 'Push Up',
    set_number: 2,
    reps: 15,
    weight_lbs: 0,
    duration_s: 32,
  });
  assert.deepEqual(parsed[2], {
    exercise: 'Plank',
    set_number: 3,
    reps: null,
    weight_lbs: 0,
    duration_s: 45,
  });

  const hist = summarizeStrengthHistory([
    { activity_id: '2', name: 'Lift B', date: '2026-12-18', duration_s: 1800, sets: parsed },
    {
      activity_id: '1',
      name: 'Lift A',
      date: '2026-12-12',
      duration_s: 1800,
      sets: [{ exercise: 'Dumbbell Bench Press', set_number: 1, reps: 8, weight_lbs: 60, duration_s: 30 }],
    },
  ]);

  const bench = hist.find((h) => h.exercise === 'Dumbbell Bench Press')!;
  assert.equal(bench.last_date, '2026-12-18');
  assert.equal(bench.last_weight_lbs, 50);
  assert.equal(bench.best_weight_lbs, 60);
  assert.equal(bench.last_reps, 10);
  assert.equal(bench.recent_sets, 2);
});

test('buildLlmProviderTargets splits comma-separated keys, uses current default models, and respects overrides', () => {
  const targets = buildLlmProviderTargets({
    FREELMMAPI_BASE_URL: 'http://localhost:8787',
    FREELMMAPI_API_KEY: 'local-key',
    GROQ_API_KEY: 'g1,g2',
    GEMINI_API_KEY: 'gem1',
    OPENROUTER_API_KEY: 'o1',
  });
  assert.equal(targets[0].provider, 'freellmapi');
  assert.equal(targets[0].url, 'http://localhost:8787/v1/chat/completions');
  assert.deepEqual(
    targets.filter((t) => t.provider === 'groq' && t.apiKey === 'g1').map((t) => t.model),
    ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']
  );
  assert.ok(targets.some((t) => t.provider === 'groq' && t.apiKey === 'g2'));
  const gemTargets = targets.filter((t) => t.provider === 'gemini');
  assert.deepEqual(
    gemTargets.map((t) => t.model),
    ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite']
  );
  assert.equal(
    gemTargets[0].url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
  );
  assert.deepEqual(
    targets.filter((t) => t.provider === 'openrouter').map((t) => t.model),
    ['openrouter/free']
  );

  const overridden = buildLlmProviderTargets({
    GROQ_API_KEY: 'g1',
    GROQ_MODELS: 'custom-groq-a,custom-groq-b',
    GEMINI_API_KEY: 'gem1',
    GEMINI_MODELS: 'gemini-custom',
    OPENROUTER_API_KEY: 'o1',
    OPENROUTER_MODELS: 'or-custom',
  });
  assert.deepEqual(
    overridden.filter((t) => t.provider === 'groq').map((t) => t.model),
    ['custom-groq-a', 'custom-groq-b']
  );
  assert.deepEqual(
    overridden.filter((t) => t.provider === 'gemini').map((t) => t.model),
    ['gemini-custom']
  );
  assert.deepEqual(
    overridden.filter((t) => t.provider === 'openrouter').map((t) => t.model),
    ['or-custom']
  );
});

test('callMultiProviderLlm sends Groq reasoning/max_tokens, omits Gemini 3+ temp, and fails over on 404/429/5xx/timeout', async () => {
  const groqBodies: Array<Record<string, unknown>> = [];
  const geminiBodies: Array<Record<string, unknown>> = [];

  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const headers = (init?.headers as Record<string, string>) ?? {};
    const auth = String(headers.Authorization ?? headers['x-goog-api-key'] ?? '');
    const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;

    if (u.includes('groq.com')) {
      groqBodies.push(parsedBody);
      // Simulate 404 model_not_found on first key, 429 on second
      if (auth.includes('secret-groq-1')) return new Response('model_not_found', { status: 404 });
      return new Response('rate limit', { status: 429 });
    }
    if (u.includes('cerebras.ai')) {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      geminiBodies.push(parsedBody);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"focus":"Upper Body"}' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('unexpected', { status: 500 });
  }) as typeof fetch;

  const result = await callMultiProviderLlm(
    [
      { role: 'system', content: 'Return JSON.' },
      { role: 'user', content: 'hi' },
    ],
    {
      env: {
        GROQ_API_KEY: 'secret-groq-1,secret-groq-2',
        CEREBRAS_API_KEY: 'secret-cerebras',
        GEMINI_API_KEY: 'secret-gemini',
        OPENROUTER_API_KEY: 'secret-openrouter',
      },
      fetchImpl: mockFetch,
      timeoutMs: 2000,
      jsonMode: true,
    }
  );

  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-3.5-flash-lite');
  assert.equal(result.text, '{"focus":"Upper Body"}');
  assert.ok(groqBodies.length >= 2);
  assert.ok(Number(groqBodies[0].max_tokens) >= 2048);
  assert.equal(groqBodies[0].reasoning_effort, 'low');

  const gemCfg = (geminiBodies[0].generationConfig ?? {}) as Record<string, unknown>;
  assert.equal('temperature' in gemCfg, false);
  assert.equal('topP' in gemCfg, false);
  assert.equal('topK' in gemCfg, false);
  assert.equal(gemCfg.responseMimeType, 'application/json');

  const allFailFetch = (async () => new Response('fail', { status: 404 })) as typeof fetch;
  await assert.rejects(
    () =>
      callMultiProviderLlm([{ role: 'user', content: 'hi' }], {
        env: { GROQ_API_KEY: 'top-secret-key-xyz' },
        fetchImpl: allFailFetch,
      }),
    (err: Error) => {
      assert.ok(!err.message.includes('top-secret-key-xyz'));
      assert.ok(err.message.includes('MODEL_NOT_FOUND_404'));
      return true;
    }
  );
});

test('buildStrengthPrompt prescribes high-effort hypertrophy & speed directly from today practice', async () => {
  const { analyzeTodayPractice } = await import('./strengthPrescription');
  const upperExercises = ['Dumbbell Bench Press', 'Incline Push Up', 'Overhead Press', 'Lateral Raise'];
  assert.equal(classifySplitBias(upperExercises), 'upper');
  assert.equal(classifySplitBias(['Bulgarian Split Squat', 'Romanian Deadlift', 'Calf Raise']), 'lower');

  // Cooldown run after a hard track workout must NOT mask the hard workout
  const practiceHard = analyzeTodayPractice(
    [
      { id: '1', name: 'Track Intervals 6x800', date: '2026-12-20', activity_type: 'running', distance_m: 6437, duration_s: 1500, avg_hr: 184 },
      { id: '2', name: 'Easy Cooldown', date: '2026-12-20', activity_type: 'running', distance_m: 1609, duration_s: 540, avg_hr: 142 },
    ] as any,
    [],
    '2026-12-20'
  );
  assert.equal(practiceHard.practice_tier, 'hard');
  assert.equal(practiceHard.run_count, 2);
  assert.ok(practiceHard.total_distance_mi >= 4.9);

  // Hard track day after push-heavy upper rotates to Upper Pull + Weighted Core (35-45 min, not soft fluff)
  const hardAfterPush = buildStrengthPrompt({
    equipment: ['Dumbbells', 'Bodyweight'],
    strengthHistory: [],
    recentSessions: [{ date: '2026-12-19', name: 'Upper Push', exercises: upperExercises }],
    todayPractice: practiceHard,
    todayRun: practiceHard.today_run,
    readiness: { score: 15, acwr_ratio: 1.2 },
  });
  assert.match(hardAfterPush.recommendedSplit, /Upper Pull/i);
  assert.ok(hardAfterPush.targetMinutes >= 35);
  assert.match(hardAfterPush.systemPrompt, /35-45 min/i);

  // Rest day (nothing synced) scales to 45-55 min full hypertrophy & track power
  const restDay = buildStrengthPrompt({
    equipment: ['Dumbbells', 'Bodyweight'],
    strengthHistory: [{ exercise: 'Dumbbell Bench Press', last_weight_lbs: 30, last_date: '2026-12-18' }],
    recentSessions: [{ date: '2026-12-18', name: 'Upper Lift', exercises: upperExercises }],
    todayPractice: { date: '2026-12-19', practice_tier: 'rest', already_lifted_today: false },
    todayRun: null,
    readiness: { score: 75, acwr_ratio: 1.0 },
    weeklySplitCounts: { upper: 2, legs: 0, core: 0 },
  });
  assert.equal(restDay.targetMinutes, 50);
  assert.match(restDay.recommendedSplit, /Lower Body Strength/i);
  assert.match(restDay.systemPrompt, /45-55 min/i);

  // Easy run day scales to 45-50 min super-effective session
  const easyDay = buildStrengthPrompt({
    equipment: ['Dumbbells', 'Bodyweight'],
    strengthHistory: [],
    recentSessions: [{ date: '2026-12-19', name: 'Leg Day', exercises: ['Bulgarian Split Squat', 'Romanian Deadlift'] }],
    todayPractice: { date: '2026-12-20', practice_tier: 'easy', already_lifted_today: false },
    todayRun: { distance_mi: 3.0, intensity: 'easy' },
    readiness: { score: 35, acwr_ratio: 1.05 },
    weeklySplitCounts: { upper: 0, legs: 2, core: 0 },
  });
  assert.equal(easyDay.targetMinutes, 45);
  assert.match(easyDay.recommendedSplit, /Upper Body Hypertrophy/i);
  assert.match(easyDay.systemPrompt, /45-50 min/i);
});

test('analyzeTodayPractice and buildStrengthPrompt dynamically detect missed_yesterday and prescribe makeup volume', async () => {
  const { analyzeTodayPractice } = await import('./strengthPrescription');
  // Last lift was 2 days ago (2026-12-18), nothing lifted yesterday (2026-12-19) -> missed_yesterday = true
  const practiceMissed = analyzeTodayPractice(
    [
      { id: 'r1', name: 'Easy Run', date: '2026-12-20', activity_type: 'running', distance_m: 4828, duration_s: 1450, avg_hr: 144 },
    ] as any,
    [
      {
        activity_id: 's1',
        name: 'Upper Lift',
        date: '2026-12-18',
        duration_s: 1800,
        sets: [{ exercise: 'Dumbbell Bench Press', set_number: 1, reps: 10, weight_lbs: 30, duration_s: 40 }],
      },
    ],
    '2026-12-20'
  );
  assert.equal(practiceMissed.lifted_yesterday, false);
  assert.equal(practiceMissed.days_since_last_lift, 2);
  assert.equal(practiceMissed.missed_yesterday, true);
  assert.equal(practiceMissed.overdue_split, 'legs');

  const makeupPrompt = buildStrengthPrompt({
    equipment: ['Dumbbells', 'Bodyweight'],
    strengthHistory: [{ exercise: 'Dumbbell Bench Press', last_weight_lbs: 30, last_date: '2026-12-18' }],
    recentSessions: [{ date: '2026-12-18', name: 'Upper Lift', exercises: ['Dumbbell Bench Press'] }],
    todayPractice: practiceMissed,
    todayRun: practiceMissed.today_run,
    readiness: { score: 75, acwr_ratio: 1.0 },
  });
  assert.match(makeupPrompt.recommendedSplit, /Makeup/i);
  assert.ok(makeupPrompt.targetMinutes >= 50);
  const parsed = JSON.parse(makeupPrompt.userPrompt) as Record<string, unknown>;
  assert.equal(parsed.missed_yesterday, true);
  assert.equal(parsed.days_since_last_lift, 2);
});
