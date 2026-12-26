import test from 'node:test';
import assert from 'node:assert/strict';
import { alignTranscriptToBcut } from '../src/aligner.js';

test('uses bcut word timestamps directly when high-precision text matches', () => {
  const bcutUtterances = [
    {
      start_time: 1000,
      end_time: 2200,
      transcript: '今天天气不错',
      words: [
        { label: '今', start_time: 1000, end_time: 1200 },
        { label: '天', start_time: 1200, end_time: 1400 },
        { label: '天', start_time: 1400, end_time: 1600 },
        { label: '气', start_time: 1600, end_time: 1800 },
        { label: '不', start_time: 1800, end_time: 2000 },
        { label: '错', start_time: 2000, end_time: 2200 },
      ],
    },
    {
      start_time: 3000,
      end_time: 4000,
      transcript: '我们出发吧',
      words: [
        { label: '我', start_time: 3000, end_time: 3200 },
        { label: '们', start_time: 3200, end_time: 3400 },
        { label: '出', start_time: 3400, end_time: 3600 },
        { label: '发', start_time: 3600, end_time: 3800 },
        { label: '吧', start_time: 3800, end_time: 4000 },
      ],
    },
  ];

  const segments = alignTranscriptToBcut('今天天气不错，我们出发吧！', bcutUtterances);

  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0], { id: 0, start: 1.0, end: 2.2, text: '今天天气不错，' });
  assert.deepEqual(segments[1], { id: 1, start: 3.0, end: 4.0, text: '我们出发吧！' });
});

test('preserves high-precision replacement characters and interpolates timestamps between anchors', () => {
  const bcutUtterances = [
    {
      start_time: 0,
      end_time: 3000,
      transcript: '我用派森写代码',
      words: [
        { label: '我', start_time: 0, end_time: 400 },
        { label: '用', start_time: 400, end_time: 800 },
        { label: '派', start_time: 800, end_time: 1200 },
        { label: '森', start_time: 1200, end_time: 1600 },
        { label: '写', start_time: 1600, end_time: 2000 },
        { label: '代', start_time: 2000, end_time: 2500 },
        { label: '码', start_time: 2500, end_time: 3000 },
      ],
    },
  ];

  const segments = alignTranscriptToBcut('我用Python写代码。', bcutUtterances);

  assert.equal(segments.length, 1);
  assert.equal(segments[0].text, '我用Python写代码。');
  assert.equal(segments[0].start, 0);
  assert.equal(segments[0].end, 3.0);
});

test('falls back to utterance-level uniform interpolation when bcut words array is empty', () => {
  const bcutUtterances = [
    {
      start_time: 500,
      end_time: 2500,
      transcript: '你好。世界',
      words: [],
    },
  ];

  const segments = alignTranscriptToBcut('你好。世界。', bcutUtterances);

  assert.equal(segments.length, 2);
  assert.equal(segments[0].text, '你好。');
  assert.equal(segments[0].start, 0.5);
  assert.equal(segments[0].end, 1.5);
  assert.equal(segments[1].text, '世界。');
  assert.equal(segments[1].start, 1.5);
  assert.equal(segments[1].end, 2.5);
});

test('handles mixed English words, case differences, and long pause splitting without punctuation', () => {
  const bcutUtterances = [
    {
      start_time: 0,
      end_time: 1000,
      transcript: 'hello world',
      words: [
        { label: 'hello', start_time: 0, end_time: 500 },
        { label: 'world', start_time: 500, end_time: 1000 },
      ],
    },
    {
      start_time: 2400,
      end_time: 3400,
      transcript: '测试完成',
      words: [
        { label: '测', start_time: 2400, end_time: 2650 },
        { label: '试', start_time: 2650, end_time: 2900 },
        { label: '完', start_time: 2900, end_time: 3150 },
        { label: '成', start_time: 3150, end_time: 3400 },
      ],
    },
  ];

  const segments = alignTranscriptToBcut('Hello World 测试完成', bcutUtterances);

  assert.equal(segments.length, 2);
  assert.equal(segments[0].text, 'Hello World');
  assert.equal(segments[0].start, 0);
  assert.equal(segments[0].end, 1.0);
  assert.equal(segments[1].text, '测试完成');
  assert.equal(segments[1].start, 2.4);
  assert.equal(segments[1].end, 3.4);
});

test('merges overly short comma fragments and avoids splitting on enumeration comma when segment is brief', () => {
  const bcutUtterances = [
    {
      start_time: 200,
      end_time: 2200,
      transcript: '哎我来讲两句啊家人们',
      words: [
        { label: '哎', start_time: 200, end_time: 450 },
        { label: '我', start_time: 450, end_time: 650 },
        { label: '来', start_time: 650, end_time: 850 },
        { label: '讲', start_time: 850, end_time: 1050 },
        { label: '两', start_time: 1050, end_time: 1250 },
        { label: '句', start_time: 1250, end_time: 1450 },
        { label: '啊', start_time: 1450, end_time: 1650 },
        { label: '家', start_time: 1650, end_time: 1850 },
        { label: '人', start_time: 1850, end_time: 2050 },
        { label: '们', start_time: 2050, end_time: 2200 },
      ],
    },
    {
      start_time: 3000,
      end_time: 4800,
      transcript: '什么体育盘啊菠菜盘啊',
      words: [
        { label: '什', start_time: 3000, end_time: 3200 },
        { label: '么', start_time: 3200, end_time: 3400 },
        { label: '体', start_time: 3400, end_time: 3600 },
        { label: '育', start_time: 3600, end_time: 3800 },
        { label: '盘', start_time: 3800, end_time: 4000 },
        { label: '啊', start_time: 4000, end_time: 4100 },
        { label: '菠', start_time: 4100, end_time: 4300 },
        { label: '菜', start_time: 4300, end_time: 4500 },
        { label: '盘', start_time: 4500, end_time: 4650 },
        { label: '啊', start_time: 4650, end_time: 4800 },
      ],
    },
  ];

  const segments = alignTranscriptToBcut('哎呀，我来讲两句啊，家人们。什么体育盘啊、菠菜盘啊。', bcutUtterances);

  assert.equal(segments.length, 2);
  assert.equal(segments[0].text, '哎呀，我来讲两句啊，家人们。');
  assert.equal(segments[0].start, 0.2);
  assert.equal(segments[0].end, 2.2);
  assert.equal(segments[1].text, '什么体育盘啊、菠菜盘啊。');
  assert.equal(segments[1].start, 3.0);
  assert.equal(segments[1].end, 4.8);
});
