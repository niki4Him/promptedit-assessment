import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate as flushPromises } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { compileScript, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as vue from 'vue';

// Exercise the real component setup with real Vue reactivity and controlled
// transport/timers. No browser, provider credentials, or new test dependency.
const filename = new URL(
    '../../resources/js/components/generations/GenerationForm.vue',
    import.meta.url,
);
const { descriptor } = parse(readFileSync(filename, 'utf8'));
const script = compileScript(descriptor, { id: 'generation-form-test' });
const compiled = ts.transpileModule(script.content, {
    compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
    },
}).outputText;

function setup(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const requests = [];
    const submissions = [];
    let transform = (data) => data;
    let cancelled = 0;
    const preview = {
        transform(callback) {
            transform = callback;
            return this;
        },
        post(url, options) {
            return new Promise((resolve, reject) => {
                requests.push({
                    url,
                    options,
                    data: transform({}),
                    resolve,
                    reject,
                });
            });
        },
        cancel() {
            // Deliberately allow an aborted transport to finish: stale results
            // must be ignored even when cancellation loses the race.
            cancelled++;
        },
    };
    const form = vue.reactive({
        prompt: '',
        size: '1024x1024',
        quality: 'medium',
        reference_images: [],
        errors: {},
        processing: false,
        clearErrors() {
            this.errors = {};
        },
        transform(callback) {
            this.transformPayload = callback;
            return this;
        },
        post(url, options) {
            submissions.push({ url, options, data: this.transformPayload() });
        },
        reset() {
            this.prompt = '';
            this.reference_images = [];
        },
    });
    const exports = {};
    const require = (name) => {
        if (name === 'vue') return vue;
        if (name === '@inertiajs/vue3') {
            return { useForm: () => form, useHttp: () => preview };
        }
        if (name === '@/routes/generations') {
            return {
                estimate: { url: () => '/generations/estimate' },
                store: { url: () => '/generations' },
            };
        }
        if (
            name.startsWith('@/components/') ||
            name === '@/lib/formatNanodollars'
        )
            return {};
        throw new Error(`Unexpected dependency: ${name}`);
    };
    // The Vue compiler transforms script setup into the component's setup()
    // function; imports are supplied above rather than running Inertia requests.
    runInNewContext(compiled, { require, exports, setTimeout, clearTimeout });
    const scope = vue.effectScope();
    const state = scope.run(() =>
        exports.default.setup({}, { expose() {}, emit() {} }),
    );
    t.after(() => scope.stop());
    return {
        state,
        form,
        requests,
        submissions,
        cancelled: () => cancelled,
        stop: () => scope.stop(),
    };
}

async function settle(request, value) {
    request.resolve(
        arguments.length === 1
            ? { estimated_user_charge_nanodollars: '72206250' }
            : value,
    );
    await flushPromises();
    await vue.nextTick();
}

async function estimate(t, h) {
    h.form.prompt = 'A lighthouse';
    t.mock.timers.tick(350);
    await settle(h.requests.at(-1));
}

await test('blocks submission before and during estimation, including direct submit calls', async (t) => {
    const h = setup(t);
    assert.equal(h.state.canSubmit.value, false);
    h.state.submit();
    h.form.prompt = 'A lighthouse';
    assert.equal(h.state.estimating.value, true);
    assert.equal(h.state.canSubmit.value, false);
    t.mock.timers.tick(349);
    assert.equal(h.requests.length, 0);
    h.state.submit();
    t.mock.timers.tick(1);
    assert.equal(h.requests.length, 1);
    assert.equal(h.state.canSubmit.value, false);
    await settle(h.requests[0]);
    assert.equal(h.state.canSubmit.value, true);
    assert.equal(h.state.estimatedCharge.value, '72206250');
    assert.equal(h.submissions.length, 0);
});

for (const [field, value] of [
    ['prompt', 'A different lighthouse'],
    ['size', '1536x1024'],
    ['quality', 'high'],
    ['reference_images', ['https://example.test/reference.png']],
]) {
    await test(`invalidates a successful estimate synchronously when ${String(field)} changes`, async (t) => {
        const h = setup(t);
        await estimate(t, h);
        assert.equal(h.state.canSubmit.value, true);
        h.form[field] = value;
        assert.equal(h.state.canSubmit.value, false);
        assert.equal(h.state.estimatedCharge.value, null);
        h.state.submit();
        assert.equal(h.submissions.length, 0);
        t.mock.timers.tick(350);
        assert.deepEqual(h.requests[1].data[field], value);
        await settle(h.requests[1]);
        assert.equal(h.state.canSubmit.value, true);
    });
}

await test('debounces rapid edits and ignores out-of-order results even after cancellation', async (t) => {
    const h = setup(t);
    h.form.prompt = 'First';
    t.mock.timers.tick(350);
    h.form.prompt = 'Second';
    h.form.prompt = 'Third';
    t.mock.timers.tick(349);
    assert.equal(h.requests.length, 1);
    assert.equal(h.state.canSubmit.value, false);
    t.mock.timers.tick(1);
    assert.equal(h.requests.length, 2);
    assert.equal(h.requests[0].data.prompt, 'First');
    assert.equal(h.requests[1].data.prompt, 'Third');
    await settle(h.requests[1], { estimated_user_charge_nanodollars: '123' });
    assert.equal(h.state.canSubmit.value, true);
    await settle(h.requests[0], { estimated_user_charge_nanodollars: '999' });
    assert.equal(h.state.estimatedCharge.value, '123');
    assert.equal(h.state.canSubmit.value, true);
    assert.ok(h.cancelled() > 0);
});

await test('a stale response cannot enable submission while the current request is pending', async (t) => {
    const h = setup(t);
    h.form.prompt = 'First';
    t.mock.timers.tick(350);
    h.form.prompt = 'Second';
    t.mock.timers.tick(350);
    await settle(h.requests[0]);
    assert.equal(h.state.canSubmit.value, false);
    assert.equal(h.state.estimating.value, true);
    await settle(h.requests[1]);
    assert.equal(h.state.canSubmit.value, true);
});

await test('failed estimates block submission and a successful retry enables it', async (t) => {
    const h = setup(t);
    h.form.prompt = 'A lighthouse';
    t.mock.timers.tick(350);
    h.requests[0].reject(new Error('Sensitive provider/network details'));
    await flushPromises();
    await vue.nextTick();
    assert.equal(h.state.canSubmit.value, false);
    assert.equal(h.state.estimateUnavailable.value, true);
    assert.equal(h.state.generationError.value, undefined);
    h.state.submit();
    assert.equal(h.submissions.length, 0);
    h.state.estimateRetry.value++;
    assert.equal(h.state.estimating.value, true);
    t.mock.timers.tick(350);
    await settle(h.requests[1]);
    assert.equal(h.state.canSubmit.value, true);
});

await test('shows backend reference validation on the correct row and clears errors on correction', async (t) => {
    const h = setup(t);
    h.form.reference_images = ['', 'bad-url'];
    h.form.prompt = 'A lighthouse';
    t.mock.timers.tick(350);
    h.requests[0].options.onError({
        'reference_images.0':
            'The reference_images.0 field must be a valid URL.',
    });
    await settle(h.requests[0], undefined);
    assert.match(h.state.referenceError(1), /valid URL/);
    assert.equal(h.state.referenceError(0), undefined);
    assert.equal(h.state.canSubmit.value, false);
    assert.equal(h.state.estimateUnavailable.value, false);
    h.form.reference_images[1] = 'https://example.test/reference.png';
    assert.equal(h.state.referenceError(1), undefined);
    t.mock.timers.tick(350);
    await settle(h.requests[1]);
    assert.equal(h.state.canSubmit.value, true);
});

await test('stale validation failures cannot replace current results', async (t) => {
    const h = setup(t);
    h.form.prompt = 'First';
    t.mock.timers.tick(350);
    h.form.prompt = 'Second';
    t.mock.timers.tick(350);
    await settle(h.requests[1]);
    h.requests[0].options.onError({ prompt: 'Old validation error' });
    await settle(h.requests[0], undefined);
    assert.equal(h.state.fieldErrors.value.prompt, undefined);
    assert.equal(h.state.canSubmit.value, true);
});

await test('invalid prompt and malformed estimate responses never enable submission', async (t) => {
    const h = setup(t);
    h.form.prompt = ' '.repeat(5);
    t.mock.timers.tick(350);
    assert.equal(h.requests.length, 0);
    h.form.prompt = 'x'.repeat(4001);
    t.mock.timers.tick(350);
    assert.equal(h.requests.length, 0);
    h.form.prompt = 'A lighthouse';
    t.mock.timers.tick(350);
    await settle(h.requests[0], { estimated_user_charge_nanodollars: null });
    assert.equal(h.state.canSubmit.value, false);
    assert.equal(h.state.estimateUnavailable.value, true);
});

await test('guards duplicate submissions immediately, before the transport marks processing', async (t) => {
    const h = setup(t);
    await estimate(t, h);
    h.state.submit();
    h.state.submit();
    assert.equal(h.submissions.length, 1);
    assert.equal(h.state.canSubmit.value, false);
    assert.equal(h.submissions[0].data.prompt, 'A lighthouse');
    h.submissions[0].options.onFinish();
    assert.equal(h.state.canSubmit.value, true);
    h.form.processing = true;
    assert.equal(h.state.canSubmit.value, false);
});

await test('unmounting cancels outstanding estimation and ignores a late result', async (t) => {
    const h = setup(t);
    h.form.prompt = 'A lighthouse';
    t.mock.timers.tick(350);
    h.stop();
    await settle(h.requests[0]);
    assert.equal(h.state.estimatedCharge.value, null);
    assert.equal(h.state.canSubmit.value, false);
    assert.ok(h.cancelled() > 0);
});
