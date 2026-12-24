import test from 'node:test';
import assert from 'node:assert/strict';
import { convert, parseNetworkRule, patternToRegex } from './convert.mjs';

const matches = (pattern, url) => new RegExp(patternToRegex(pattern), 'i').test(url);
const of = (text, ex = []) => convert([text], ex).rules;
const blocks = (rules) => rules.filter((r) => r.action.type === 'block');
const hides = (rules) => rules.filter((r) => r.action.type === 'css-display-none');

test('|| はホスト名の区切りから当てはまる', () => {
  assert.ok(matches('||ads.com^', 'https://ads.com/x'));
  assert.ok(matches('||ads.com^', 'https://a.b.ads.com:8080/x'));
  assert.ok(!matches('||ads.com^', 'https://badads.com/x'));
  assert.ok(!matches('||ads.com^', 'https://ads.com.example/x'));
  assert.ok(!matches('||ads.com^', 'https://example.com/?u=ads.com/'));
});

test('^ は区切り文字と URL の終わりに当てはまる', () => {
  assert.ok(matches('||a.com/ad^', 'https://a.com/ad'));
  assert.ok(matches('||a.com/ad^', 'https://a.com/ad?x=1'));
  assert.ok(!matches('||a.com/ad^', 'https://a.com/adopt'));
  assert.ok(matches('/ad^*.js', 'https://a.com/ad/x.js'));
});

test('| は先頭と末尾を固定し、* は任意の文字列になる', () => {
  assert.ok(matches('|https://a.com/*.gif|', 'https://a.com/x.gif'));
  assert.ok(!matches('|https://a.com/*.gif|', 'https://a.com/x.gif?1'));
  assert.ok(matches('||a.com^|', 'https://a.com/'));
  assert.ok(!matches('||a.com^|', 'https://a.com/app.js'));
  assert.ok(matches('.gif?ad=', 'https://a.com/x.gif?ad=1'));
  assert.ok(!matches('.gif?ad=', 'https://a.com/xygifad=1'));
});

test('WebKit が扱えない正規表現は捨てる', () => {
  assert.equal(patternToRegex('/a{3}/'), null);
  assert.equal(patternToRegex('/(a|b)/'), null);
  assert.equal(patternToRegex('/\\w+/'), null);
  assert.equal(patternToRegex('/ad\\d+\\.js/'), 'ad[0-9]+\\.js');
});

test('オプションを Safari の条件に変える', () => {
  const [rule] = blocks(of('||a.com^$script,third-party,domain=x.jp|y.jp'));
  assert.deepEqual(rule.trigger['resource-type'], ['script']);
  assert.deepEqual(rule.trigger['load-type'], ['third-party']);
  assert.deepEqual(rule.trigger['if-domain'], ['*x.jp', '*y.jp']);
});

test('除外の種類は、残りの種類の列挙になる', () => {
  const [rule] = blocks(of('/ads/$~image'));
  assert.ok(!rule.trigger['resource-type'].includes('image'));
  assert.ok(rule.trigger['resource-type'].includes('script'));
});

test('意味を変えずに表せないルールは捨てる', () => {
  assert.equal(parseNetworkRule('||a.com^$csp=x').skip, 'option:csp');
  assert.equal(parseNetworkRule('||a.com^$domain=x.jp|~y.x.jp').skip, 'mixed-domains');
  assert.equal(parseNetworkRule('||a.com^$object').skip, 'type');
});

test('種類の指定が無いルールは、ページそのものを止めない', () => {
  const rules = of('||a.com^\n||scam.com^$document');
  const top = rules.findIndex((r) => r.trigger['load-context']?.[0] === 'top-frame' && r.action.type === 'ignore-previous-rules');
  const plain = rules.findIndex((r) => r.trigger['url-filter'].includes('//+([^:/]+\\.)?a\\.com'));
  const scam = rules.findIndex((r) => r.trigger['url-filter'].includes('scam'));
  assert.ok(plain < top && top < scam);
  assert.deepEqual(rules[scam].trigger['load-context'], ['top-frame']);
});

test('例外は対応する遮断より後に来る。もう片方のリストからは例外だけを使う', () => {
  const rules = of('||a.com^', ['@@||a.com/ok.js\n||b.com^\n##.x']);
  const at = (s) => rules.findIndex((r) => r.trigger['url-filter'].includes(s));
  assert.equal(rules[at('ok\\.js')].action.type, 'ignore-previous-rules');
  assert.ok(at('ok\\.js') > at('a\\.com[:/]'));
  assert.equal(at('b\\.com'), -1);
  assert.equal(hides(rules).length, 0);
});

test('広告枠を隠すルールより後に、全ページへ効く例外を置かない', () => {
  const rules = of('||a.com^\n@@||b.com^\n##.ad\nx.jp##.pr\n@@||c.com^$generichide');
  const firstHide = rules.findIndex((r) => r.action.type === 'css-display-none');
  assert.ok(rules.slice(firstHide).every((r) => r.action.type === 'css-display-none'));
});

test('generichide とセレクタの例外は、対象サイトの除外になる', () => {
  const rules = hides(of('##.ad\n##.pr\nx.jp#@#.pr\n@@||y.jp^$generichide'));
  const find = (s) => rules.find((r) => r.action.selector === s).trigger['unless-domain'];
  assert.deepEqual(find('.ad'), ['*y.jp']);
  assert.deepEqual(find('.pr').sort(), ['*x.jp', '*y.jp']);
});

test('同じサイトのセレクタは1つにまとめる', () => {
  const rules = hides(of('x.jp##.a\nx.jp##.b\ny.jp##.a'));
  assert.deepEqual(rules.map((r) => r.action.selector), ['.a, .b', '.a']);
});

test('標準でないセレクタと拡張構文は捨てる', () => {
  const { rules, skipped } = convert([
    '##.a:has-text(x)\nx.jp#?#.b\nx.jp##.c {top:0;}\n##.d:has(.e:has(.f))\n##.ok\n##.g:has(.h):has(.i)',
  ]);
  assert.equal(hides(rules)[0].action.selector, '.ok, .g:has(.h):has(.i)');
  assert.equal(skipped.selector, 4);
});

test('example.* は主なドメインに展開し、国際化ドメインは変換する', () => {
  const [wild] = hides(of('amazon.*##.ad'));
  assert.ok(wild.trigger['if-domain'].includes('*amazon.co.jp'));
  const [idn] = hides(of('例え.jp##.ad'));
  assert.deepEqual(idn.trigger['if-domain'], ['*xn--r8jz45g.jp']);
});

test('badfilter は指定したルールを取り消す', () => {
  assert.equal(blocks(of('||a.com^$script\n||a.com^$script,badfilter')).length, 0);
});

test('サイトごとの例外は最後に置く', () => {
  const rules = of('##.ad\n@@||x.jp^$document');
  assert.deepEqual(rules.at(-1), {
    trigger: { 'url-filter': '.*', 'if-domain': ['*x.jp'] }, action: { type: 'ignore-previous-rules' },
  });
});

test('ページを指す例外は、そのページだけに効く', () => {
  const last = of('##.ad\n@@||x.jp/a/b.html$document').at(-1);
  assert.equal(last.trigger['if-domain'], undefined);
  const [top] = last.trigger['if-top-url'];
  assert.ok(new RegExp(top).test('https://x.jp/a/b.html'));
  assert.ok(!new RegExp(top).test('https://x.jp/other'));
});

test('サイト別のセレクタは、例外と親子関係のサイトでは隠さない', () => {
  assert.equal(hides(of('x.jp##.ad\nsub.x.jp#@#.ad')).length, 0);
  assert.equal(hides(of('sub.x.jp##.ad\nx.jp#@#.ad')).length, 0);
  const [rule] = hides(of('x.jp,y.jp##.ad\nsub.x.jp#@#.ad'));
  assert.deepEqual(rule.trigger['if-domain'], ['*y.jp']);
  assert.equal(hides(of('x.jp##.ad\nnotx.jp#@#.ad')).length, 1);
});

test('generichide は、domain に書かれたサイトにも効く', () => {
  const [rule] = hides(of('##.ad\n@@$generichide,domain=x.jp|y.jp'));
  assert.deepEqual(rule.trigger['unless-domain'], ['*x.jp', '*y.jp']);
});
