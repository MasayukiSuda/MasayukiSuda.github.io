// Adblock Plus 形式のフィルタを Safari のコンテンツブロッカーの JSON に変換する。
// 外部ライブラリは使わない。使い方は README.md。
import { domainToASCII } from 'node:url';

/** Safari の1拡張あたりの上限。超えるとリスト全体が読み込まれない。 */
export const RULE_LIMIT = 150_000;

const SELECTORS_PER_RULE = 200;

// ABP の種類 → Safari の resource-type。subdocument は、後で最上位の文書を除外する前提で document にする。
const TYPE_MAP = {
  script: ['script'],
  image: ['image', 'svg-document'],
  stylesheet: ['style-sheet'],
  font: ['font'],
  media: ['media'],
  xmlhttprequest: ['fetch'],
  websocket: ['websocket'],
  ping: ['ping'],
  other: ['other'],
  subdocument: ['document'],
};
// Safari に当たるものが無い種類。指定されても、ほかの種類だけで判断する。
const TYPES_WITHOUT_EQUIVALENT = new Set(['object', 'object-subrequest', 'webrtc']);

// `example.*` を展開する先。Safari はドメイン末尾のワイルドカードを扱えない。
const WILDCARD_TLDS = [
  'com', 'net', 'org', 'jp', 'co.jp', 'ne.jp', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'com.au', 'com.br',
  'com.mx', 'com.tr', 'com.tw', 'com.hk', 'com.sg', 'co.in', 'in', 'co.kr', 'nl', 'pl', 'pt', 'se', 'no', 'dk',
  'fi', 'be', 'at', 'ch', 'cz', 'ie', 'ru', 'info', 'io', 'to', 'tv', 'me', 'cc', 'co',
];

// 標準の CSS に無い書き方。1つでも混ざると、まとめたルールごと無効になる。
const NON_STANDARD_SELECTOR =
  /:-abp-|:has-text\(|:contains\(|:upward\(|:xpath\(|:matches-|:min-text-length\(|:watch-attr\(|:nth-ancestor\(|:style\(|:remove\(|:others\(|\+js\(|^\^/;

/** `:has()` の中の `:has()` は CSS で認められていない。 */
function hasNestedHas(selector) {
  for (let at = selector.indexOf(':has('); at >= 0; at = selector.indexOf(':has(', at + 1)) {
    let depth = 1;
    for (let i = at + 5; i < selector.length && depth > 0; i++) {
      if (selector[i] === '(') depth++;
      else if (selector[i] === ')') depth--;
      else if (selector.startsWith(':has(', i)) return true;
    }
  }
  return false;
}

const isUsableSelector = (selector) =>
  isAscii(selector) &&
  !NON_STANDARD_SELECTOR.test(selector) &&
  !/\{[^}]*\}\s*$/.test(selector) && // ABP の「見た目を変える」書き方
  !hasNestedHas(selector);

const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function expandDomain(raw) {
  const domain = raw.trim().toLowerCase();
  const names = domain.endsWith('.*')
    ? WILDCARD_TLDS.map((tld) => `${domain.slice(0, -2)}.${tld}`)
    : [domain];
  return names
    .map((name) => domainToASCII(name))
    .filter((name) => /^[a-z0-9._-]+$/.test(name));
}

function parseDomains(list, separator) {
  const include = [];
  const exclude = [];
  let requested = false;
  for (const entry of list.split(separator)) {
    if (!entry) continue;
    if (entry.startsWith('~')) {
      exclude.push(...expandDomain(entry.slice(1)));
    } else {
      requested = true;
      include.push(...expandDomain(entry));
    }
  }
  // 対象サイトの指定があったのに1つも使えないなら、全サイト向けに化けさせない。
  return { include, exclude, unusable: requested && include.length === 0 };
}

/** ABP の URL パターンを、WebKit が扱える範囲の正規表現にする。扱えなければ null。 */
export function patternToRegex(pattern) {
  if (!isAscii(pattern)) return null;

  if (pattern.length > 1 && pattern.startsWith('/') && pattern.endsWith('/')) {
    const body = pattern
      .slice(1, -1)
      .replace(/\\\//g, '/')
      .replace(/\\d/g, '[0-9]');
    // WebKit は選択 (|)、回数指定、先読み、\w などの省略記法を受け付けない。
    return /[|{}]|\(\?|\\[a-z]/i.test(body) ? null : body;
  }

  let rest = pattern;
  let prefix = '';
  if (rest.startsWith('||')) {
    prefix = '^[^:]+://+([^:/]+\\.)?';
    rest = rest.slice(2);
  } else if (rest.startsWith('|')) {
    prefix = '^';
    rest = rest.slice(1);
  }
  let suffix = '';
  if (rest.endsWith('|')) {
    suffix = '$';
    rest = rest.slice(0, -1);
  }
  if (!prefix) rest = rest.replace(/^\*+/, '');
  if (!suffix) rest = rest.replace(/\*+$/, '');
  if (rest === '') return prefix || suffix ? null : '.*';

  const hostOnly = !suffix && prefix.length > 1 && /^[a-z0-9.-]+\^$/i.test(rest);
  if (hostOnly) return `${prefix}${escapeRegex(rest.slice(0, -1))}[:/]`;

  let endsWithSeparator = false;
  if (!suffix && rest.endsWith('^')) {
    endsWithSeparator = true;
    rest = rest.slice(0, -1);
  }
  const body = rest
    .split('')
    .map((c) => (c === '*' ? '.*' : c === '^' ? '[^a-z0-9_.%-]' : escapeRegex(c)))
    .join('');
  // `^` は URL の終わりにも当てはまる。
  return prefix + body + (endsWithSeparator ? '([^a-z0-9_.%-].*)?$' : suffix);
}

function splitOptions(line) {
  if (/^\/.*\/$/.test(line)) return [line, ''];
  const at = line.lastIndexOf('$');
  if (at < 0 || !/^[\w~-]+(=[^,]*)?(,[\w~-]+(=[^,]*)?)*$/.test(line.slice(at + 1))) return [line, ''];
  return [line.slice(0, at), line.slice(at + 1)];
}

/** @returns {{skip: string} | object} */
export function parseNetworkRule(line) {
  const exception = line.startsWith('@@');
  const [pattern, optionText] = splitOptions(exception ? line.slice(2) : line);
  const rule = {
    exception, pattern, types: [], excludedTypes: [], document: false, popup: false, generichide: false,
    party: null, matchCase: false, domains: { include: [], exclude: [], unusable: false },
  };
  let sawTypeWithoutEquivalent = false;

  for (const option of optionText ? optionText.split(',') : []) {
    const [rawName, value] = option.split(/=(.*)/s);
    const negated = rawName.startsWith('~');
    const name = (negated ? rawName.slice(1) : rawName).toLowerCase();
    if (TYPE_MAP[name]) (negated ? rule.excludedTypes : rule.types).push(name);
    else if (TYPES_WITHOUT_EQUIVALENT.has(name)) sawTypeWithoutEquivalent ||= !negated;
    else if (name === 'document') rule.document = !negated;
    else if (name === 'popup') rule.popup = !negated;
    else if (name === 'third-party') rule.party = negated ? 'first-party' : 'third-party';
    else if (name === 'domain') rule.domains = parseDomains(value ?? '', '|');
    else if (name === 'match-case') rule.matchCase = true;
    else if (name === 'generichide' && exception) rule.generichide = true;
    else if (name === 'important') continue;
    else return { skip: `option:${name}` };
  }

  if (rule.domains.unusable) return { skip: 'domain' };
  const { include, exclude } = rule.domains;
  // Safari は対象と除外を同時に指定できない。止めすぎるより、止めない方を選ぶ。
  if (include.length && exclude.length && !exception) return { skip: 'mixed-domains' };
  if (sawTypeWithoutEquivalent && !rule.types.length && !rule.document && !rule.popup) return { skip: 'type' };
  rule.regex = patternToRegex(pattern);
  if (rule.regex === null) return { skip: 'pattern' };
  return rule;
}

function domainCondition({ include, exclude }) {
  if (include.length) return { 'if-domain': [...new Set(include)].map((d) => `*${d}`) };
  if (exclude.length) return { 'unless-domain': [...new Set(exclude)].map((d) => `*${d}`) };
  return {};
}

function networkTrigger(rule, resourceTypes) {
  return {
    'url-filter': rule.regex,
    ...(rule.matchCase && { 'url-filter-is-case-sensitive': true }),
    ...(resourceTypes && { 'resource-type': resourceTypes }),
    ...(rule.party && { 'load-type': [rule.party] }),
    ...domainCondition(rule.domains),
  };
}

function resourceTypesOf(rule) {
  if (rule.types.length) return [...new Set(rule.types.flatMap((t) => TYPE_MAP[t]))];
  if (!rule.excludedTypes.length) return null;
  const names = Object.keys(TYPE_MAP).filter((t) => !rule.excludedTypes.includes(t));
  return [...new Set(names.flatMap((t) => TYPE_MAP[t]))];
}

/** パターンが指すホスト名。ホスト名で始まらなければ null。 */
function hostOf(pattern) {
  const host = pattern.match(/^(?:\|\||\|?https?:\/\/)([a-z0-9.-]+?)(\.?\*|[\^/:|]|$)/i);
  if (!host) return null;
  const name = host[1].replace(/\.$/, '');
  return expandDomain(host[1].endsWith('.') || host[2].startsWith('.') ? `${name}.*` : name);
}

const isSameOrSubdomain = (domain, parent) => domain === parent || domain.endsWith(`.${parent}`);

const chunk = (items, size) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

const hide = (trigger, selectors) =>
  chunk(selectors, SELECTORS_PER_RULE).map((part) => ({
    trigger: { 'url-filter': '.*', ...trigger },
    action: { type: 'css-display-none', selector: part.join(', ') },
  }));

/**
 * フィルタを Safari のルールに変換する。
 * @param {string[]} texts 変換するフィルタ
 * @param {string[]} exceptionTexts 通信の例外 (@@) だけを使うフィルタ。拡張をまたいで例外が効かないため、もう片方のリストを渡す
 */
export function convert(texts, exceptionTexts = []) {
  const skipped = {};
  const skip = (reason) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };

  const network = [];
  const genericSelectors = new Set();
  const siteSelectors = []; // { include, exclude, selector }
  const selectorExceptions = new Map(); // selector -> Set(domain)。'*' は全サイト
  const badfilters = new Set();

  const lines = [
    ...texts.flatMap((t) => t.split(/\r?\n/)).map((l) => [l.trim(), false]),
    ...exceptionTexts.flatMap((t) => t.split(/\r?\n/)).map((l) => [l.trim(), true]),
  ];

  for (const [line, exceptionsOnly] of lines) {
    if (!line || line.startsWith('!') || /^\[.*\]$/.test(line)) continue;

    const cosmetic = line.match(/^([^/|@"!]*?)(#@?[?$%]?#)(.+)$/);
    if (cosmetic) {
      if (exceptionsOnly) continue;
      const [, domainText, marker, selector] = cosmetic;
      if ((marker !== '##' && marker !== '#@#') || !isUsableSelector(selector)) {
        skip('selector');
        continue;
      }
      const domains = parseDomains(domainText, ',');
      if (domains.unusable) { skip('domain'); continue; }
      if (marker === '#@#') {
        const set = selectorExceptions.get(selector) ?? new Set();
        (domains.include.length ? domains.include : ['*']).forEach((d) => set.add(d));
        selectorExceptions.set(selector, set);
      } else if (!domains.include.length && !domains.exclude.length) {
        genericSelectors.add(selector);
      } else {
        siteSelectors.push({ ...domains, selector });
      }
      continue;
    }

    if (exceptionsOnly && !line.startsWith('@@')) continue;
    if (/[$,]badfilter(,|$)/.test(line)) {
      badfilters.add(line.replace(/,badfilter|badfilter,|\$badfilter$/, ''));
      continue;
    }
    const rule = parseNetworkRule(line);
    if (rule.skip) { if (!exceptionsOnly) skip(rule.skip); continue; }
    network.push({ ...rule, line });
  }

  const active = network.filter((r) => !badfilters.has(r.line));
  const blocks = active.filter((r) => !r.exception);
  const exceptions = active.filter((r) => r.exception && !r.generichide);
  const isSubresource = (r) => r.types.length > 0 || (!r.document && !r.popup);

  const block = { type: 'block' };
  const ignore = { type: 'ignore-previous-rules' };

  // ignore-previous-rules は、それより前のルールすべてに効く。順番を変えると例外の範囲が変わる。
  const rules = [
    // 1. 画像・スクリプト・iframe など
    ...blocks.filter(isSubresource).map((r) => ({ trigger: networkTrigger(r, resourceTypesOf(r)), action: block })),
    ...exceptions.filter(isSubresource).map((r) => ({ trigger: networkTrigger(r, resourceTypesOf(r)), action: ignore })),
    // 2. 種類の指定が無いルールで、ページそのものを止めない (ABP の既定と同じ)
    { trigger: { 'url-filter': '.*', 'resource-type': ['document'], 'load-context': ['top-frame'] }, action: ignore },
    { trigger: { 'url-filter': '.*', 'resource-type': ['popup'] }, action: ignore },
    // 3. ページそのものやポップアップを止めるルール
    ...blocks.filter((r) => r.document).map((r) => ({
      trigger: { ...networkTrigger(r, ['document']), 'load-context': ['top-frame'] }, action: block,
    })),
    ...blocks.filter((r) => r.popup).map((r) => ({ trigger: networkTrigger(r, ['popup']), action: block })),
    ...exceptions.filter((r) => r.popup).map((r) => ({ trigger: networkTrigger(r, ['popup']), action: ignore })),
  ];

  // 4. 広告枠を隠すルール。ignore-previous-rules を使うと通信のルールまで消えるため、対象サイトの除外で表す。
  const noGenericHide = new Set();
  for (const r of active.filter((r) => r.generichide)) {
    // `@@$generichide,domain=a.com|b.com` のように、サイトが domain だけに書かれることもある。
    const sites = r.domains.include.length ? r.domains.include : hostOf(r.pattern) ?? [];
    sites.forEach((d) => noGenericHide.add(d));
  }

  const plainGeneric = [];
  for (const selector of genericSelectors) {
    const except = selectorExceptions.get(selector);
    if (!except) plainGeneric.push(selector);
    else if (!except.has('*')) rules.push(...hide(domainCondition({ include: [], exclude: [...noGenericHide, ...except] }), [selector]));
  }
  rules.push(...hide(domainCondition({ include: [], exclude: [...noGenericHide] }), plainGeneric));

  const bySite = new Map();
  for (const { include, exclude, selector } of siteSelectors) {
    const except = selectorExceptions.get(selector) ?? new Set();
    if (except.has('*')) continue;
    if (include.length && exclude.length) { skip('mixed-domains'); continue; }
    // if-domain はサブドメインにも効く。例外と親子関係にあるサイトは、隠しすぎないよう対象から外す。
    const kept = include.filter((d) => ![...except].some((e) => isSameOrSubdomain(d, e) || isSameOrSubdomain(e, d)));
    if (include.some((d) => !kept.includes(d) && [...except].some((e) => e !== d && isSameOrSubdomain(e, d)))) {
      skip('partial-selector-exception');
    }
    const domains = {
      include: kept,
      exclude: include.length ? [] : [...exclude, ...except, ...noGenericHide],
    };
    if (include.length && !domains.include.length) continue;
    const key = JSON.stringify(domains);
    if (!bySite.has(key)) bySite.set(key, { domains, selectors: new Set() });
    bySite.get(key).selectors.add(selector);
  }
  for (const { domains, selectors } of bySite.values()) rules.push(...hide(domainCondition(domains), [...selectors]));

  // 5. ページごと除外する例外。ホスト名だけの指定はサイト全体、それ以外は当てはまる URL のページだけに効かせる。
  for (const r of exceptions.filter((r) => r.document)) {
    if (r.domains.include.length || r.domains.exclude.length || r.party) { skip('document-exception'); continue; }
    const host = r.pattern.match(/^\|\|([a-z0-9.-]+)\^?$/i)?.[1];
    const page = host ? { 'if-domain': expandDomain(host).map((d) => `*${d}`) } : { 'if-top-url': [r.regex] };
    rules.push({ trigger: { 'url-filter': '.*', ...page }, action: ignore });
  }

  const seen = new Set();
  const unique = [];
  for (const rule of rules) {
    const key = JSON.stringify(rule);
    // 例外は位置に意味があるので、重複していても残す。
    if (rule.action.type !== 'ignore-previous-rules') {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    unique.push(rule);
  }
  return { rules: unique, skipped };
}
