import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prerenderGroup, hostKey, siteKey, unmatchedReason, diagnosedFailure, isGap, isInconclusiveWithChromeReuse, otherNavigationOutcome, reportScope, reuseDifference, reuseGap, singleBrowserReuseBySite, targetVerdict} from '../report-metrics.mjs';
import {prefetchResponseScope} from './replay.mjs';
import {compareTargets} from './run-comparison.mjs';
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

test('group the matched pair by the observed prefetch response after a redirect', () => {
  const source = 'https://example.com/';
  const target = 'https://example.com/article';
  const firefox = {
    responseUrl: 'https://www.example.com/article/',
    timeline: [
      {event: 'network.responseStarted', status: 301, redirect: 0},
      {event: 'network.responseStarted', status: 200, redirect: 1},
      {event: 'network.fetchError', redirect: 1},
    ],
  };
  firefox.responseScope = prefetchResponseScope(source, target, firefox);
  assert.equal(reportScope({scope: 'Same origin', firefox}), 'Same-site cross-origin');
  assert.equal(prefetchResponseScope(source, target, {...firefox, timeline: []}), undefined);
  assert.equal(reportScope({scope: 'Same origin', activationVerdict: 'Expected cross-site restriction',
    firefox: {redirect: {scope:'Cross-site'}}}), 'Cross-site');
});

test('compare diagnosed failures against observed completion on a later build', () => {
  const source = 'https://example.com/';
  const target = 'https://www.example.com/article';
  const before = {
    site: source, chromePage: source, firefoxPage: source, url: target,
    activationVerdict: 'Inconclusive',
    chrome: {outcome:'ready', responseUrl:target},
    firefox: {outcome:'failed', responseUrl:target},
    geckoCause: 'Opaque Response Blocking',
  };
  const after = {
    ...before,
    firefox: {outcome:'response', responseUrl:target},
    geckoCause: undefined,
  };
  assert.deepEqual(compareTargets([before], [before]), {pairs:1, earlierGaps:1, latestGaps:1});
  assert.deepEqual(compareTargets([before], [after]), {pairs:1, earlierGaps:1, latestGaps:0});
  assert.equal(compareTargets([before], [{...after, firefox: {outcome:'sent'}}]).pairs, 0);
  assert.equal(compareTargets([before], [{...after, firefox: {outcome:'response', responseUrl:source}}]).pairs, 0);
  assert.equal(compareTargets([{...after, activationVerdict:reuseGap}], [after]).pairs, 0);
});

test('find reuse differences in both directions on comparable navigations', () => {
  const url = 'https://example.com/article';
  const used = {activation:{state:'used',url}};
  const ordinary = {activation:{state:'ordinary',url}};
  const chromeOnly = {chrome:used, firefox:ordinary, activationVerdict:reuseGap};
  const firefoxOnly = {chrome:ordinary, firefox:used, activationVerdict:'Chrome did not use prefetch'};

  assert.equal(reuseDifference(chromeOnly), 'chrome');
  assert.equal(reuseDifference(firefoxOnly), 'firefox');
  assert.equal(reuseDifference({...firefoxOnly, activationVerdict:'Inconclusive'}), undefined);
  assert.equal(reuseDifference({...firefoxOnly, activationVerdict:'Expected cross-site restriction'}), undefined);
  assert.equal(reuseDifference({...firefoxOnly, chrome:{activation:{state:'unobserved'}}}), undefined);
  assert.equal(reuseDifference({...firefoxOnly, chrome:{activation:{state:'ordinary',url:'https://example.com/'}}}), undefined);
  assert.equal(reuseDifference({...firefoxOnly, chrome:used}), undefined);
});

test('use the full site population for one-sided reuse observations', () => {
  const reused = browser => ({[browser]:{activation:{state:'used'}}, [browser === 'chrome' ? 'firefox' : 'chrome']:{}});
  const rows = [
    {site:'https://www.example.com/', ...reused('chrome')},
    {site:'https://example.com/second-entry', ...reused('firefox')},
    {site:'https://other.example/', ...reused('chrome')},
    {site:'https://www.other.example/another', ...reused('chrome')},
    {site:'https://third.example/', ...reused('firefox')},
  ];
  assert.deepEqual([...singleBrowserReuseBySite(rows)], [['other.example','chrome'], ['third.example','firefox']]);
});

test('identify the other browser’s navigation result independently of prefetch failure', () => {
  const url = 'https://example.com/article';
  const reused = {activation:{state:'used',url}};
  const ordinary = {activation:{state:'ordinary',url}};
  const row = {chrome:reused, firefox:ordinary, activationVerdict:reuseGap};
  assert.equal(otherNavigationOutcome(row, 'chrome'), 'confirmed-no-reuse');
  assert.equal(otherNavigationOutcome({...row, activationVerdict:'Inconclusive'}, 'chrome'), 'inconclusive');
  assert.equal(otherNavigationOutcome({...row, firefox:{activation:{state:'unobserved'}}}, 'chrome'), 'unobserved');
  assert.equal(otherNavigationOutcome({...row, firefox:{activation:{state:'ordinary',url:url+'/different'}}}, 'chrome'), 'different-url');
  assert.equal(otherNavigationOutcome({...row, navigationDestinationsDiffer:true}, 'chrome'), 'different-url');
});

test('Inspect resolves www aliases and keeps missing sites distinct', () => {
  assert.equal(hostKey('WWW.Ionos.DE'), siteKey('https://www.ionos.de/'));
  assert.equal(hostKey('ionos.de'), siteKey('https://www.ionos.de/'));
  assert.notEqual(hostKey('cloud.ionos.de'), hostKey('ionos.de'));
  assert.match(unmatchedReason([]), /no public entry/);
  const page = {coverage:'Matched link moved before click'};
  assert.equal(unmatchedReason([page, page]), page.coverage);
  assert.match(unmatchedReason([{}]), /No reason recorded/);
});

test('classify prerender by explicit prefetch declarations across the same site', () => {
  const declared = {prerender:{declared:1,started:true},sources:[]};
  const prefetch = {sources:['HTTP header']};
  assert.equal(prerenderGroup([prefetch]), '');
  assert.equal(prerenderGroup([declared]), 'only');
  assert.equal(prerenderGroup([declared,prefetch]), 'both');
  assert.equal(prerenderGroup([{...declared,sources:['Inline']}]), 'both');
});
