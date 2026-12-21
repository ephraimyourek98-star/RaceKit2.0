import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gramsToLbs,
  humanizeExerciseName,
  parseGarmlinkExerciseSets,
  summarizeStrengthHistory,
} from './watchData';
import { buildLlmProviderTargets, callMultiProviderLlm } from '../../server';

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

test('buildLlmProviderTargets splits comma-separated keys and includes optional FreeLLMAPI proxy', () => {
  const targets = buildLlmProviderTargets({
    FREELMMAPI_BASE_URL: 'http://localhost:8787',
    FREELMMAPI_API_KEY: 'local-key',
    GROQ_API_KEY: 'g1,g2',
    OPENROUTER_API_KEY: 'o1',
  });
  assert.equal(targets[0].provider, 'freellmapi');
  assert.equal(targets[0].url, 'http://localhost:8787/v1/chat/completions');
  assert.ok(targets.some((t) => t.provider === 'groq' && t.apiKey === 'g1'));
  assert.ok(targets.some((t) => t.provider === 'groq' && t.apiKey === 'g2'));
  assert.ok(targets.some((t) => t.provider === 'openrouter' && t.apiKey === 'o1'));
});

test('callMultiProviderLlm fails over on 429, 5xx, and timeout without leaking keys', async () => {
  const calls: string[] = [];
  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
    calls.push(`${String(url)}::${auth}`);
    if (auth.includes('secret-groq-1')) {
      return new Response('rate limit', { status: 429 });
    }
    if (auth.includes('secret-groq-2')) {
      return new Response('server error', { status: 503 });
    }
    if (auth.includes('secret-cerebras')) {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"focus":"Upper Body"}' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const result = await callMultiProviderLlm(
    [{ role: 'user', content: 'hi' }],
    {
      env: {
        GROQ_API_KEY: 'secret-groq-1,secret-groq-2',
        CEREBRAS_API_KEY: 'secret-cerebras',
        OPENROUTER_API_KEY: 'secret-openrouter',
      },
      fetchImpl: mockFetch,
      timeoutMs: 2000,
      jsonMode: true,
    }
  );

  assert.equal(result.provider, 'openrouter');
  assert.equal(result.text, '{"focus":"Upper Body"}');
  assert.ok(calls.length >= 4);

  const allFailFetch = (async () => new Response('fail', { status: 500 })) as typeof fetch;
  await assert.rejects(
    () =>
      callMultiProviderLlm([{ role: 'user', content: 'hi' }], {
        env: { GROQ_API_KEY: 'top-secret-key-xyz' },
        fetchImpl: allFailFetch,
      }),
    (err: Error) => {
      assert.ok(!err.message.includes('top-secret-key-xyz'));
      return true;
    }
  );
});
