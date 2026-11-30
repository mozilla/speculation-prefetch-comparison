import assert from 'node:assert/strict';
import {test} from 'node:test';
import {diagnosedFailure, isGap, isInconclusiveWithChromeReuse, reuseGap, targetVerdict} from '../report-metrics.mjs';
import {hostnameFingerprint, publicationPolicy} from './publication-policy.mjs';

test('count a diagnosed prefetch failure independently of navigation reuse', () => {
  const orb = {
    activationVerdict: 'Inconclusive',
    chrome: {outcome: 'ready', activation: {state: 'used'}},
    firefox: {outcome: 'failed'},
    geckoCause: 'Opaque Response Blocking · JavaScript validation failed',
  };
  assert.equal(targetVerdict(orb, true), diagnosedFailure);
  assert(isGap(orb, true));
  assert(!isInconclusiveWithChromeReuse(orb));
  assert(isGap({...orb, chrome: {outcome: 'ready'}}, true));
  assert.equal(targetVerdict({...orb, activationVerdict: reuseGap}, true), reuseGap);
  assert(!isGap({...orb, chrome: {outcome: 'failure'}}, true));
  assert(isInconclusiveWithChromeReuse({...orb, geckoCause: undefined}));
});

test('keep an expected cross-site redirect out of the gap count', () => {
  const rejection = {
    activationVerdict: 'Inconclusive',
    chrome: {outcome: 'ready'},
    firefox: {outcome: 'sent', redirect: {scope: 'Same origin', reason: 'Referrer policy check'}},
    geckoEvents: [{event: 'Speculative redirect rejected'}],
  };
  assert.equal(targetVerdict(rejection, true), diagnosedFailure);
  assert(!isGap({...rejection, activationVerdict: 'Expected cross-site restriction'}, true));
  assert(!isGap({...rejection, firefox: {redirect: {scope: 'Cross-site', reason: 'Referrer policy check'}}}, true));
});

test('screen parent domains and supplemental exclusions without exposing URL parameters', () => {
  const {publicUrl, blockedHost} = publicationPolicy(new Set(['category.example']), [hostnameFingerprint('miss.example')]);
  assert.equal(publicUrl('https://replay.example/article?session=123#section'), 'https://replay.example/article');
  assert.equal(publicUrl('https://www.CATEGORY.example./'), undefined);
  assert.equal(publicUrl('https://sub.miss.example/'), undefined);
  assert.equal(publicUrl('https://localhost:8000/'), undefined);
  assert.equal(publicUrl('https://user:password@replay.example/'), undefined);
  assert.equal(publicUrl('http://127.0.0.1/'), undefined);
  assert.equal(blockedHost('notcategory.example'), false);
});
