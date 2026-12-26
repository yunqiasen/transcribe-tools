'use strict';
const { copySrtMeta } = require('./srt');

const DIGIT_MAP = {
  零: 0, 〇: 0, 幺: 1, 一: 1, 二: 2, 两: 2,
  三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const EXCLUDED_PHRASES = new Set([
  '一定', '一般', '一直', '一样', '一模', '一切', '一起', '一贯', '一再', '一举',
  '一身', '一世', '一概', '一时', '一并', '一味', '一天', '一年', '一代', '一生',
  '十月', '十分', '十足', '十字', '千万', '万一', '万分', '百万', '百般', '千方',
  '两军', '两难', '三心', '四面', '五四', '七夕', '八方', '九霄', '十全',
]);

function digitsToArabic(str) {
  return Array.from(str, ch => String(DIGIT_MAP[ch])).join('');
}

function parseChineseInt(str) {
  if (!str) return null;
  if (/^[零〇幺一二三四五六七八九]+$/.test(str)) return digitsToArabic(str);
  let total = 0;
  let current = 0;
  let seenUnit = false;
  for (const ch of str) {
    if (ch in DIGIT_MAP) {
      current = DIGIT_MAP[ch];
    } else if (ch === '十') {
      total += (current || (seenUnit ? 0 : 1)) * 10;
      current = 0;
      seenUnit = true;
    } else if (ch === '百') {
      if (!current) return null;
      total += current * 100;
      current = 0;
      seenUnit = true;
    } else if (ch === '千') {
      if (!current) return null;
      total += current * 1000;
      current = 0;
      seenUnit = true;
    } else {
      return null;
    }
  }
  return String(total + current);
}

function applyStep(text, applied, pattern, replacer, reason) {
  const next = text.replace(pattern, replacer);
  if (next !== text) applied.push({ from: pattern.source, to: reason, reason });
  return next;
}

function applyQwenRulesToText(rawText) {
  let text = String(rawText || '');
  const applied = [];

  // 1. 英文前缀 + 逐位汉字数字（含幺或>=2位），如 Gw 幺九零五二幺 -> GW190521
  text = applyStep(
    text,
    applied,
    /\b([A-Za-z]{2,6})[ \t]+([零〇幺一二三四五六七八九]{2,8})(?![零〇幺一二三四五六七八九十百千万亿])/g,
    (_, prefix, digits) => {
      const normalizedPrefix = prefix.length === 2 ? prefix.toUpperCase() : prefix;
      return `${normalizedPrefix}${digitsToArabic(digits)}`;
    },
    'Qwen英文代号逐位读数还原',
  );

  // 2. 常见型号/格式前缀 + 汉字数字（修 Qwen ITN 退化如 MP 四 -> MP4）
  text = applyStep(
    text,
    applied,
    /\b(MP|H|HTTP|IPv|GPT|GLM|Qwen|Vue|USB|DDR)[ \t]+([零〇幺一二三四五六七八九]{1,4})(?![零〇幺一二三四五六七八九十百千万亿])/gi,
    (_, prefix, digits) => `${prefix}${digitsToArabic(digits)}`,
    'Qwen型号数字还原',
  );

  // 3. 快捷键口述：Win 加 R -> Win+R
  text = applyStep(
    text,
    applied,
    /\b(Win|Ctrl|Alt|Cmd|Shift)[ \t]*加[ \t]*([A-Za-z0-9]|F1[0-2]|F[1-9])\b/gi,
    (_, modifier, key) => `${modifier}+${key.toUpperCase()}`,
    'Qwen快捷键还原',
  );

  // 4. 含「幺」的编号串（至少2位），如 史蒂文森二幺八 -> 史蒂文森218、汉六幺八 -> 汉618
  text = applyStep(
    text,
    applied,
    /([零〇幺一二三四五六七八九]*幺[零〇幺一二三四五六七八九]*)/g,
    match => (match.length >= 2 ? digitsToArabic(match) : match),
    'Qwen逐位编号幺读法还原',
  );

  // 5. 四位年份（1800-2099），仅在明确年份/书名/标点边界触发
  text = applyStep(
    text,
    applied,
    /(?<!\d)(一[八九][零〇一二三四五六七八九]{2}|二[零〇][零〇一二三四五六七八九]{2})(?=[年》）\s，。！？；：]|$)/g,
    match => digitsToArabic(match),
    'Qwen四位年份数字化',
  );

  // 6. 数值区间 + 明确计量单位，如 六到十二摄氏度 -> 6到12摄氏度（保留单位原文，不损信息）
  text = applyStep(
    text,
    applied,
    /([零〇一二两三四五六七八九十百千]+)到([零〇一二两三四五六七八九十百千]+)(摄氏度|度|倍|多?兆|天|年|小时|分钟|秒|路|箱|个|万|亿|%|％)/g,
    (match, left, right, unit) => {
      const a = parseChineseInt(left);
      const b = parseChineseInt(right);
      return a && b ? `${a}到${b}${unit}` : match;
    },
    'Qwen区间数字安全ITN',
  );

  // 7. 零下温度，如 零下三摄氏度 -> 零下3摄氏度（保留“零下”“摄氏度”不丢原话）
  text = applyStep(
    text,
    applied,
    /(零下)([零〇一二两三四五六七八九十百千]+)(摄氏度|度)/g,
    (match, neg, num, unit) => {
      const parsed = parseChineseInt(num);
      return parsed ? `${neg}${parsed}${unit}` : match;
    },
    'Qwen零下温度安全ITN',
  );

  // 8. 精确时间点，如 十点三十分 -> 10点30分
  text = applyStep(
    text,
    applied,
    /([零〇一二两三四五六七八九十]{1,3})点([零〇一二三四五六七八九十]{1,3})分/g,
    (match, hour, minute) => {
      const h = parseChineseInt(hour);
      const m = parseChineseInt(minute);
      if (!h || !m || Number(h) > 24 || Number(m) > 59) return match;
      return `${h}点${m}分`;
    },
    'Qwen时刻安全ITN',
  );

  // 9. 月日完整日期，如 三月十五日 -> 3月15日（跳过“十月革命”等固定专名）
  text = applyStep(
    text,
    applied,
    /([一二三四五六七八九十]{1,2})月([一二三四五六七八九十]{1,3})(日|号)/g,
    (match, month, day, suffix) => {
      const m = parseChineseInt(month);
      const d = parseChineseInt(day);
      if (!m || !d || Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return match;
      return `${m}月${d}${suffix}`;
    },
    'Qwen月日安全ITN',
  );

  // 10. 万/亿大数量级，如 一百三十万倍 -> 130万倍、七十亿光年 -> 70亿光年
  text = applyStep(
    text,
    applied,
    /(?<![成千上])([一二两三四五六七八九十百千]+)(多?万|多?亿)(倍|光年|个|元|人|次|吨|米|公里|兆|箱|台|套|条)?/g,
    (match, num, scale, unit = '') => {
      if (EXCLUDED_PHRASES.has(`${num}${scale[0]}`)) return match;
      if (num.length === 1 && num !== '十' && !unit) return match;
      const parsed = parseChineseInt(num);
      return parsed ? `${parsed}${scale}${unit}` : match;
    },
    'Qwen大数量级安全ITN',
  );

  // 11. 高确定性计量/日期/温度（十 或 >=2位中文数字，跳过单字非精确数如 一个/三个/一座 及成语）
  text = applyStep(
    text,
    applied,
    /(?<![第])(十|[零〇一二两三四五六七八九十百千]{2,})(号|日|摄氏度|多?兆|路|箱|个|倍|%|％|毫米|厘米|米|公里|克|千克|公斤|秒|分钟|小时)/g,
    (match, num, unit) => {
      if (EXCLUDED_PHRASES.has(`${num}${unit[0]}`)) return match;
      const parsed = parseChineseInt(num);
      if (!parsed) return match;
      if (unit === '号' || unit === '日') {
        const val = Number(parsed);
        if (val < 1 || val > 31) return match;
      }
      return `${parsed}${unit}`;
    },
    'Qwen计量数字安全ITN',
  );

  return { text, applied };
}

function applyQwenRules(subtitles) {
  const result = subtitles.map(sub => {
    const { text, applied } = applyQwenRulesToText(sub.text);
    const prevApplied = Array.isArray(sub.appliedCorrections) ? sub.appliedCorrections : [];
    const out = { id: sub.id, timestamp: sub.timestamp, text };
    Object.defineProperty(out, 'appliedCorrections', {
      value: applied.length ? [...prevApplied, ...applied] : prevApplied,
      enumerable: false,
      configurable: true,
    });
    return out;
  });
  return copySrtMeta(subtitles, result);
}

function collectQwenHints(baseline) {
  const hints = [];
  const seen = new Set();
  const pushHint = (cueId, matched, to, span, reason, ruleKey) => {
    const key = `${cueId}:${ruleKey}:${span[0]}:${span[1]}`;
    if (seen.has(key)) return;
    seen.add(key);
    hints.push({ cueId, ruleKey, from: matched, matched, to, span, reason, domain: 'general', caseSensitive: false });
  };

  for (const sub of baseline) {
    const text = sub.text;

    // 线索 1：单汉字 + 3~4位数字（如 汉618、碳618），提示可能是英文缩写前缀被汉化
    const codeRe = /(?<![0-9A-Za-z])([\u4e00-\u9fff][0-9]{3,4})(?![0-9])/g;
    let match;
    while ((match = codeRe.exec(text)) !== null) {
      const phrase = match[1];
      if (/^[在从到于的为是有给向与和或第共约近超满破][0-9]/.test(phrase)) continue;
      pushHint(
        sub.id,
        phrase,
        '[核验是否为英文代号+数字]',
        [match.index, match.index + phrase.length],
        'Qwen疑似中英混排丢英文前缀（单汉字+编号数字），仅在上下文或元数据有明确依据时还原',
        'qwen:dropped_latin_prefix',
      );
    }

    // 线索 2：高概率程度补语“的 -> 得”（如 压缩的足够小、炒的特别软烂），绝不自动改，交 AI 结合句法判断
    const deRe = /(?<=[压缩炒做写说看跑长得听学读走站坐吃拿放打剪切开合煮烤煎炸洗拌炖蒸改调配建控变理])的(?=(?:足够|特别|非常|太|挺|极其))/g;
    while ((match = deRe.exec(text)) !== null) {
      pushHint(
        sub.id,
        '的',
        '得',
        [match.index, match.index + 1],
        'Qwen高频同音虚词提示：后接程度补语时可能应为“得”，须结合全句结构判断',
        'qwen:particle_de',
      );
    }

    // 线索 3：连续重复锣鼓/唱腔拟声片段，提醒 AI 严禁脑补改写
    const noiseRe = /(?:([咣哐咚锵沧浪大嗡当][\u4e00-\u9fff]{0,1})\1{2,}|[咣哐咚锵沧浪]{3,})/g;
    while ((match = noiseRe.exec(text)) !== null) {
      pushHint(
        sub.id,
        match[0],
        match[0],
        [match.index, match.index + match[0].length],
        '疑似唱腔/锣鼓拟声词，纯文本无法还原声学内容，保留原文或列待定，不得编造',
        'qwen:onomatopoeia_guard',
      );
    }
  }

  return hints;
}

module.exports = { applyQwenRulesToText, applyQwenRules, collectQwenHints };
