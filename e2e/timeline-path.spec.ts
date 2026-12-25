import { test, expect } from '@playwright/test';
import { processData } from '../src/utils/dataProcessor';

test('timelinePath の各地点をオフセット時刻で一度だけ取り込む', async () => {
  const points = await processData({
    semanticSegments: [{
      startTime: '2025-05-01T09:00:00+09:00',
      timelinePath: [
        { point: 'geo:35.7,139.8', durationMinutesOffsetFromStartTime: '20' },
        { point: 'geo:35.6,139.7', durationMinutesOffsetFromStartTime: '5' },
        { point: 'geo:35.5,139.6', durationMinutesOffsetFromStartTime: '0' },
      ],
      activity: { end: 'geo:35.8,139.9', timestamp: '2025-05-01T09:30:00+09:00' },
    }],
  }, () => {});

  expect(points).toEqual([
    { lat: 35.5, lng: 139.6, ts: Date.parse('2025-05-01T09:00:00+09:00'), year: 2025 },
    { lat: 35.6, lng: 139.7, ts: Date.parse('2025-05-01T09:05:00+09:00'), year: 2025 },
    { lat: 35.7, lng: 139.8, ts: Date.parse('2025-05-01T09:20:00+09:00'), year: 2025 },
    { lat: 35.8, lng: 139.9, ts: Date.parse('2025-05-01T09:30:00+09:00'), year: 2025 },
  ]);
});

test('空または無効な timelinePath しかなければ位置情報なしとして扱う', async () => {
  for (const timelinePath of [[], [{ point: 'geo:invalid,invalid' }]]) {
    await expect(processData({
      semanticSegments: [{ startTime: '2025-05-01T09:00:00+09:00', timelinePath }],
    }, () => {})).rejects.toThrow('位置情報が見つかりませんでした。');
  }
});
