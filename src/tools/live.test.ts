import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type { youtube_v3 } from '@googleapis/youtube';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TIMEZONE_ENV } from '../config.js';
import { TokenStore } from '../auth/token-store.js';
import { MEDIA_ROOT_ENV } from '../files/file-guard.js';
import { createServer } from '../server.js';
import { toUtcIso } from './live.js';
import { UNTRUSTED_NOTICE } from './result.js';
import type { YouTubeFactory } from './youtube.js';

const emptyStore = new TokenStore({ get: () => null, set: () => undefined, delete: () => false });
const BID = 'abcdefghijk';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const broadcast: youtube_v3.Schema$LiveBroadcast = {
  id: BID,
  snippet: { title: 'Old', description: 'Keep me', scheduledStartTime: '2026-12-01T18:00:00Z' },
  status: { privacyStatus: 'private', lifeCycleStatus: 'ready', selfDeclaredMadeForKids: false },
  contentDetails: {
    boundStreamId: 's1',
    enableDvr: true,
    enableEmbed: true,
    enableAutoStart: false,
    enableAutoStop: true,
    latencyPreference: 'normal',
    monitorStream: { enableMonitorStream: true, broadcastStreamDelayMs: 0, embedHtml: '<iframe>' },
  },
};

function fakeYouTube() {
  const api = {
    liveBroadcasts: {
      insert: vi.fn((p: { requestBody: youtube_v3.Schema$LiveBroadcast }) =>
        Promise.resolve({ data: { ...p.requestBody, id: BID } }),
      ),
      bind: vi.fn().mockResolvedValue({ data: {} }),
      list: vi.fn().mockResolvedValue({ data: { nextPageToken: 'N', items: [broadcast] } }),
      update: vi.fn((p: { requestBody: unknown }) => Promise.resolve({ data: p.requestBody })),
    },
    liveStreams: {
      list: vi.fn().mockResolvedValue({
        data: {
          items: [
            {
              id: 's1',
              snippet: { title: 'OBS' },
              contentDetails: { isReusable: true },
              status: { streamStatus: 'ready', healthStatus: { status: 'noData' } },
              cdn: {
                ingestionType: 'rtmp',
                resolution: 'variable',
                frameRate: 'variable',
                ingestionInfo: { ingestionAddress: 'rtmp://a.rtmp.youtube.com/live2', streamName: 'abcd-efgh-ijkl-mnop' },
              },
            },
          ],
        },
      }),
    },
    videos: {
      list: vi.fn().mockResolvedValue({ data: { items: [{ id: BID, snippet: { title: 'Old', categoryId: '22' }, status: { privacyStatus: 'private' } }] } }),
      update: vi.fn().mockResolvedValue({ data: {} }),
    },
    thumbnails: { set: vi.fn().mockResolvedValue({ data: { items: [] } }) },
    playlistItems: { insert: vi.fn().mockResolvedValue({ data: { id: 'pi1' } }) },
  };
  const factory = vi.fn<YouTubeFactory>(() => api as unknown as youtube_v3.Youtube);
  return { factory, api };
}

async function connect(yt: YouTubeFactory, elicit?: () => ElicitResult) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(emptyStore, yt).connect(serverTransport);
  const client = new Client({ name: 'test', version: '0' }, { capabilities: elicit ? { elicitation: {} } : {} });
  if (elicit) client.setRequestHandler(ElicitRequestSchema, elicit);
  await client.connect(clientTransport);
  return client;
}

function parseData(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  const content = result.content as { type: string; text: string }[];
  const parsed = JSON.parse(content[0]?.text ?? '') as { notice: string; untrustedData: Record<string, unknown> };
  expect(parsed.notice).toBe(UNTRUSTED_NOTICE);
  return parsed.untrustedData;
}

function errorText(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content as { text: string }[])[0]?.text ?? '';
}

let root: string;

beforeAll(async () => {
  // Fixed "now", so start times in the tests stay in the future.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
  root = await mkdtemp(join(tmpdir(), 'yt-live-'));
  await writeFile(join(root, 'cover.png'), PNG);
  vi.stubEnv(MEDIA_ROOT_ENV, root);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('toUtcIso', () => {
  it('uses the time zone for local times, incl. summer/winter time', () => {
    expect(toUtcIso('2026-12-01T19:00', 'Europe/Bratislava')).toBe('2026-12-01T18:00:00.000Z');
    expect(toUtcIso('2026-07-01T19:00:30', 'Europe/Bratislava')).toBe('2026-07-01T17:00:30.000Z');
    expect(toUtcIso('2026-12-01T19:00', 'UTC')).toBe('2026-12-01T19:00:00.000Z');
  });

  it('keeps an explicit offset', () => {
    expect(toUtcIso('2026-12-01T19:00+02:00', 'Europe/Bratislava')).toBe('2026-12-01T17:00:00.000Z');
    expect(toUtcIso('2026-12-01T19:00Z', 'Europe/Bratislava')).toBe('2026-12-01T19:00:00.000Z');
  });

  it('rejects impossible dates and times', () => {
    expect(() => toUtcIso('2026-02-30T19:00', 'UTC')).toThrow('not a real date/time');
    expect(() => toUtcIso('2026-12-01T24:00', 'UTC')).toThrow('not a real date/time');
    expect(() => toUtcIso('2026-02-30T19:00Z', 'UTC')).toThrow('not a real date/time');
    expect(() => toUtcIso('2026-12-01T19:00+25:00', 'UTC')).toThrow('invalid UTC offset');
    expect(() => toUtcIso('soon', 'UTC')).toThrow('Invalid start time');
  });

  it('rejects a start in the past', () => {
    expect(() => toUtcIso('2026-05-31T23:00', 'UTC')).toThrow('in the past');
    expect(() => toUtcIso('2026-05-31T23:00Z', 'UTC')).toThrow('in the past');
  });

  it('rejects an unknown time zone with a clear error', () => {
    expect(() => toUtcIso('2026-12-01T19:00', 'Mars/Olympus')).toThrow('Unknown time zone: Mars/Olympus');
    expect(() => toUtcIso('2026-12-01T19:00', 'Not a zone')).toThrow('Unknown time zone');
  });
});

describe('live tools', () => {
  it('have correct annotations and never expose transition', async () => {
    const { tools } = await (await connect(fakeYouTube().factory)).listTools();
    const ann = (name: string) => tools.find((t) => t.name === name)?.annotations;
    for (const name of ['live_list_broadcasts', 'live_get_broadcast', 'live_list_streams']) {
      expect(ann(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
    }
    expect(ann('live_schedule_broadcast')).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    for (const name of ['live_update_broadcast', 'live_publish_broadcast']) {
      expect(ann(name)).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    }
    expect(tools.map((t) => t.name).filter((n) => /transition|start|stop/.test(n))).toEqual([]);
  });

  it('live_schedule_broadcast runs the full flow with private default', async () => {
    const yt = fakeYouTube();
    const client = await connect(yt.factory);
    const result = await client.callTool({
      name: 'live_schedule_broadcast',
      arguments: {
        title: 'Live',
        description: 'Desc',
        startTime: '2026-12-01T19:00',
        streamId: 's1',
        thumbnailPath: 'cover.png',
        categoryId: '10',
        tags: ['a'],
        defaultLanguage: 'sk',
        playlistId: 'PL1',
        enableDvr: false,
      },
    });

    expect(result.isError).toBeFalsy();
    expect(yt.factory).toHaveBeenCalledWith('core');
    expect(yt.api.liveBroadcasts.insert).toHaveBeenCalledWith({
      part: ['snippet', 'status', 'contentDetails'],
      requestBody: {
        snippet: { title: 'Live', description: 'Desc', scheduledStartTime: '2026-12-01T18:00:00.000Z' },
        status: { privacyStatus: 'private' },
        contentDetails: { enableDvr: false },
      },
    });
    expect(yt.api.liveBroadcasts.bind).toHaveBeenCalledWith({ id: BID, part: ['id'], streamId: 's1' });
    expect(yt.api.thumbnails.set.mock.calls[0]?.[0]).toMatchObject({ videoId: BID, media: { mimeType: 'image/png' } });
    expect(yt.api.videos.update).toHaveBeenCalledWith({
      part: ['snippet'],
      requestBody: { id: BID, snippet: { title: 'Old', tags: ['a'], categoryId: '10', defaultLanguage: 'sk' } },
    });
    expect(yt.api.playlistItems.insert).toHaveBeenCalledWith({
      part: ['snippet'],
      requestBody: { snippet: { playlistId: 'PL1', resourceId: { kind: 'youtube#video', videoId: BID } } },
    });
    expect(parseData(result)).toMatchObject({
      broadcastId: BID,
      privacyStatus: 'private',
      steps: { insert: 'ok', bind: 'ok', thumbnail: 'ok', videoDetails: 'ok', playlist: 'ok' },
      failedSteps: [],
    });
  });

  it('live_schedule_broadcast sends only given options and skips missing steps', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_schedule_broadcast',
      arguments: { title: 'Live', startTime: '2026-12-01T19:00Z' },
    });
    expect(yt.api.liveBroadcasts.insert).toHaveBeenCalledWith({
      part: ['snippet', 'status'],
      requestBody: { snippet: { title: 'Live', scheduledStartTime: '2026-12-01T19:00:00.000Z' }, status: { privacyStatus: 'private' } },
    });
    expect(parseData(result)).toMatchObject({
      steps: { insert: 'ok', bind: 'skipped', thumbnail: 'skipped', videoDetails: 'skipped', playlist: 'skipped' },
    });
  });

  it('live_schedule_broadcast uses the time zone from YT_CORE_MCP_TIMEZONE by default', async () => {
    vi.stubEnv(TIMEZONE_ENV, 'UTC');
    const yt = fakeYouTube();
    await (await connect(yt.factory)).callTool({
      name: 'live_schedule_broadcast',
      arguments: { title: 'Live', startTime: '2026-12-01T19:00' },
    });
    expect(yt.api.liveBroadcasts.insert).toHaveBeenCalledWith({
      part: ['snippet', 'status'],
      requestBody: { snippet: { title: 'Live', scheduledStartTime: '2026-12-01T19:00:00.000Z' }, status: { privacyStatus: 'private' } },
    });
    vi.stubEnv(TIMEZONE_ENV, undefined);
  });

  it('live_schedule_broadcast reports a failed step and keeps the broadcast', async () => {
    const yt = fakeYouTube();
    yt.api.liveBroadcasts.bind.mockRejectedValue(new Error('Stream not found'));
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_schedule_broadcast',
      arguments: { title: 'Live', startTime: '2026-12-01T19:00', streamId: 'bad', playlistId: 'PL1' },
    });
    expect(result.isError).toBeFalsy();
    const data = parseData(result);
    expect(data).toMatchObject({
      broadcastId: BID,
      steps: { bind: { error: 'Stream not found' }, playlist: 'ok' },
      failedSteps: ['bind'],
    });
    expect(data['note']).toMatch(/NOT deleted/);
  });

  it('live_schedule_broadcast checks the thumbnail before creating anything', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_schedule_broadcast',
      arguments: { title: 'Live', startTime: '2026-12-01T19:00', thumbnailPath: '../outside.png' },
    });
    expect(result.isError).toBe(true);
    expect(yt.api.liveBroadcasts.insert).not.toHaveBeenCalled();
  });

  it('live_update_broadcast merges into current broadcast', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_update_broadcast',
      arguments: { broadcastId: BID, startTime: '2026-12-02T20:00', latencyPreference: 'low' },
    });
    expect(result.isError).toBeFalsy();
    expect(yt.api.liveBroadcasts.update).toHaveBeenCalledWith({
      part: ['snippet', 'contentDetails'],
      requestBody: {
        id: BID,
        snippet: { title: 'Old', description: 'Keep me', scheduledStartTime: '2026-12-02T19:00:00.000Z' },
        contentDetails: {
          enableDvr: true,
          enableEmbed: true,
          latencyPreference: 'low',
          enableAutoStart: false,
          enableAutoStop: true,
          monitorStream: { enableMonitorStream: true, broadcastStreamDelayMs: 0 },
        },
      },
    });
    expect(yt.api.videos.update).not.toHaveBeenCalled();
    expect(parseData(result)).toMatchObject({ steps: { broadcast: 'ok' }, failedSteps: [] });
  });

  it('sets madeForKids on the broadcast and on the video (Studio audience answer)', async () => {
    const yt = fakeYouTube();
    const client = await connect(yt.factory);
    await client.callTool({
      name: 'live_schedule_broadcast',
      arguments: { title: 'Live', startTime: '2026-12-01T19:00', madeForKids: false },
    });
    expect(yt.api.liveBroadcasts.insert.mock.calls[0]?.[0].requestBody.status).toEqual({
      privacyStatus: 'private',
      selfDeclaredMadeForKids: false,
    });
    const statusOnly = {
      part: ['status'],
      requestBody: { id: BID, status: { privacyStatus: 'private', selfDeclaredMadeForKids: false } },
    };
    expect(yt.api.videos.update).toHaveBeenLastCalledWith(statusOnly);

    const result = await client.callTool({ name: 'live_update_broadcast', arguments: { broadcastId: BID, madeForKids: false } });
    expect(parseData(result)).toMatchObject({ steps: { broadcast: 'ok', videoDetails: 'ok' }, failedSteps: [] });
    expect(yt.api.videos.update).toHaveBeenLastCalledWith(statusOnly);
    expect(yt.api.videos.update).toHaveBeenCalledTimes(2);
  });

  it('live_update_broadcast sets broadcast language and paid promotion on the video only', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_update_broadcast',
      arguments: { broadcastId: BID, defaultAudioLanguage: 'sk', hasPaidProductPlacement: false },
    });
    expect(parseData(result)).toMatchObject({ steps: { videoDetails: 'ok' }, failedSteps: [] });
    expect(yt.api.liveBroadcasts.update).not.toHaveBeenCalled();
    expect(yt.api.videos.update).toHaveBeenCalledWith({
      part: ['snippet', 'paidProductPlacementDetails'],
      requestBody: {
        id: BID,
        snippet: { title: 'Old', categoryId: '22', defaultAudioLanguage: 'sk' },
        paidProductPlacementDetails: { hasPaidProductPlacement: false },
      },
    });
  });

  it('live_update_broadcast refuses an empty patch', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({ name: 'live_update_broadcast', arguments: { broadcastId: BID } });
    expect(result.isError).toBe(true);
    expect(yt.api.liveBroadcasts.update).not.toHaveBeenCalled();
  });

  it('live_schedule_broadcast rejects invalid input without calling YouTube', async () => {
    const yt = fakeYouTube();
    const client = await connect(yt.factory);
    const call = (args: Record<string, unknown>) =>
      client.callTool({ name: 'live_schedule_broadcast', arguments: { title: 'Live', startTime: '2026-12-01T19:00', ...args } });

    for (const args of [
      { startTime: '2026-02-30T19:00' },
      { startTime: '2026-01-01T19:00' },
      { timezone: 'Mars/Olympus' },
      { title: 'Live <b>' },
      { description: 'Ahoj > svet' },
      { description: 'ž'.repeat(2501) },
      { tags: ['a'.repeat(250), 'b'.repeat(250)] },
    ]) {
      expect((await call(args)).isError, JSON.stringify(args).slice(0, 80)).toBe(true);
    }
    expect(yt.api.liveBroadcasts.insert).not.toHaveBeenCalled();

    expect((await call({ timezone: 'Mars/Olympus' })).content).toEqual([
      { type: 'text', text: 'Unknown time zone: Mars/Olympus. Use an IANA name, e.g. "Europe/Bratislava".' },
    ]);
    // Slovak text right at the byte limit is fine.
    expect((await call({ description: 'ž'.repeat(2500) })).isError).toBeFalsy();
  });

  it('live_update_broadcast rejects a start in the past without calling YouTube', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_update_broadcast',
      arguments: { broadcastId: BID, startTime: '2026-01-01T19:00Z' },
    });
    expect(errorText(result)).toContain('in the past');
    expect(yt.api.liveBroadcasts.list).not.toHaveBeenCalled();
    expect(yt.api.liveBroadcasts.update).not.toHaveBeenCalled();
  });

  it('live_publish_broadcast changes privacy after confirmation', async () => {
    const yt = fakeYouTube();
    const elicit = vi.fn((): ElicitResult => ({ action: 'accept', content: { confirm: true } }));
    const result = await (await connect(yt.factory, elicit)).callTool({
      name: 'live_publish_broadcast',
      arguments: { broadcastId: BID, privacyStatus: 'public' },
    });
    expect(result.isError).toBeFalsy();
    expect(elicit).toHaveBeenCalledOnce();
    expect(yt.api.liveBroadcasts.update).toHaveBeenCalledWith({
      part: ['status'],
      requestBody: { id: BID, status: { privacyStatus: 'public', selfDeclaredMadeForKids: false } },
    });
  });

  it('live_publish_broadcast does nothing without confirmation', async () => {
    const yt = fakeYouTube();
    const declined = await (await connect(yt.factory, () => ({ action: 'decline' }))).callTool({
      name: 'live_publish_broadcast',
      arguments: { broadcastId: BID, privacyStatus: 'public' },
    });
    expect(declined.isError).toBe(true);
    expect(errorText(declined)).toMatch(/not confirmed/);
    const unsupported = await (await connect(yt.factory)).callTool({
      name: 'live_publish_broadcast',
      arguments: { broadcastId: BID, privacyStatus: 'unlisted' },
    });
    expect(unsupported.isError).toBe(true);
    expect(errorText(unsupported)).toMatch(/does not support elicitation/);
    expect(yt.api.liveBroadcasts.update).not.toHaveBeenCalled();
  });

  it('live_publish_broadcast explains an API refusal with a YouTube Studio hint', async () => {
    const yt = fakeYouTube();
    yt.api.liveBroadcasts.update.mockRejectedValue(new Error('Forbidden'));
    const result = await (await connect(yt.factory, () => ({ action: 'accept', content: { confirm: true } }))).callTool({
      name: 'live_publish_broadcast',
      arguments: { broadcastId: BID, privacyStatus: 'public' },
    });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toMatch(/Forbidden[\s\S]*YouTube Studio: https:\/\/studio\.youtube\.com\/video\/abcdefghijk/);
  });

  it('live_list_broadcasts filters by status', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({ name: 'live_list_broadcasts', arguments: {} });
    expect(yt.api.liveBroadcasts.list).toHaveBeenCalledWith({
      part: ['snippet', 'status', 'contentDetails'],
      broadcastStatus: 'upcoming',
      broadcastType: 'all',
      maxResults: 10,
    });
    expect(parseData(result)).toEqual({
      nextPageToken: 'N',
      items: [
        {
          id: BID,
          title: 'Old',
          scheduledStartTime: '2026-12-01T18:00:00Z',
          privacyStatus: 'private',
          lifeCycleStatus: 'ready',
          boundStreamId: 's1',
        },
      ],
    });
  });

  it('live_get_broadcast returns details and settings', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({ name: 'live_get_broadcast', arguments: { broadcastId: BID } });
    expect(yt.api.liveBroadcasts.list).toHaveBeenCalledWith({ part: ['snippet', 'status', 'contentDetails'], id: [BID] });
    expect(parseData(result)).toMatchObject({ id: BID, description: 'Keep me', enableDvr: true, latencyPreference: 'normal' });

    yt.api.liveBroadcasts.list.mockResolvedValue({ data: { items: [] } });
    const missing = await (await connect(yt.factory)).callTool({ name: 'live_get_broadcast', arguments: { broadcastId: BID } });
    expect(missing.isError).toBe(true);
  });

  it('live_list_streams masks the stream key', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({ name: 'live_list_streams', arguments: {} });
    expect(yt.api.liveStreams.list).toHaveBeenCalledWith({
      part: ['snippet', 'cdn', 'status', 'contentDetails'],
      mine: true,
      maxResults: 10,
    });
    const text = JSON.stringify(result.content);
    expect(text).not.toContain('abcd-efgh');
    expect(parseData(result)).toMatchObject({ items: [{ id: 's1', isReusable: true, streamKey: '****mnop' }] });
  });
});

describe('live_schedule_broadcast privacy confirmation', () => {
  const args = { title: 'Live', startTime: '2026-12-01T19:00Z' };

  it('asks before scheduling a public broadcast', async () => {
    const yt = fakeYouTube();
    const elicit = vi.fn((): ElicitResult => ({ action: 'accept', content: { confirm: true } }));
    const result = await (await connect(yt.factory, elicit)).callTool({
      name: 'live_schedule_broadcast',
      arguments: { ...args, privacyStatus: 'public' },
    });
    expect(result.isError).toBeFalsy();
    expect(elicit).toHaveBeenCalledOnce();
    expect(yt.api.liveBroadcasts.insert.mock.calls[0]?.[0].requestBody.status).toEqual({ privacyStatus: 'public' });
  });

  it('creates nothing when declined or the client cannot confirm', async () => {
    const yt = fakeYouTube();
    const declined = await (await connect(yt.factory, () => ({ action: 'decline' }))).callTool({
      name: 'live_schedule_broadcast',
      arguments: { ...args, privacyStatus: 'unlisted' },
    });
    expect(errorText(declined)).toMatch(/not confirmed/);
    const unsupported = await (await connect(yt.factory)).callTool({
      name: 'live_schedule_broadcast',
      arguments: { ...args, privacyStatus: 'public' },
    });
    expect(errorText(unsupported)).toMatch(/does not support elicitation/);
    expect(yt.api.liveBroadcasts.insert).not.toHaveBeenCalled();
  });

  it('does not ask for a private broadcast', async () => {
    const yt = fakeYouTube();
    const elicit = vi.fn((): ElicitResult => ({ action: 'decline' }));
    const result = await (await connect(yt.factory, elicit)).callTool({ name: 'live_schedule_broadcast', arguments: args });
    expect(result.isError).toBeFalsy();
    expect(elicit).not.toHaveBeenCalled();
  });
});

describe('live_list_broadcasts broadcastType', () => {
  it('passes the event / persistent filter to YouTube', async () => {
    for (const broadcastType of ['event', 'persistent']) {
      const yt = fakeYouTube();
      const result = await (await connect(yt.factory)).callTool({
        name: 'live_list_broadcasts',
        arguments: { status: 'all', broadcastType },
      });
      expect(result.isError).toBeFalsy();
      expect(yt.api.liveBroadcasts.list).toHaveBeenCalledWith(expect.objectContaining({ broadcastStatus: 'all', broadcastType }));
    }
  });

  it('rejects an unknown broadcastType without calling YouTube', async () => {
    const yt = fakeYouTube();
    const result = await (await connect(yt.factory)).callTool({
      name: 'live_list_broadcasts',
      arguments: { broadcastType: 'other' },
    });
    expect(result.isError).toBe(true);
    expect(yt.api.liveBroadcasts.list).not.toHaveBeenCalled();
  });
});

describe('live_list_broadcasts stale flag', () => {
  async function listItems(items: youtube_v3.Schema$LiveBroadcast[]) {
    const yt = fakeYouTube();
    yt.api.liveBroadcasts.list.mockResolvedValue({ data: { items } });
    const result = await (await connect(yt.factory)).callTool({ name: 'live_list_broadcasts', arguments: {} });
    return parseData(result)['items'] as Record<string, unknown>[];
  }

  it('flags never-started broadcasts with a past or missing start time', async () => {
    const items = await listItems([
      { id: 'a', snippet: { scheduledStartTime: '2022-03-01T18:00:00Z' }, status: { lifeCycleStatus: 'ready' } },
      { id: 'b', snippet: { scheduledStartTime: '2022-03-01T18:00:00Z' }, status: { lifeCycleStatus: 'created' } },
      { id: 'c', snippet: {}, status: { lifeCycleStatus: 'created' } },
    ]);
    expect(items.map((i) => i['stale'])).toEqual([true, true, true]);
  });

  it('does not flag future or already started broadcasts', async () => {
    const items = await listItems([
      { id: 'a', snippet: { scheduledStartTime: '2026-12-01T18:00:00Z' }, status: { lifeCycleStatus: 'ready' } },
      { id: 'b', snippet: { scheduledStartTime: '2022-03-01T18:00:00Z' }, status: { lifeCycleStatus: 'complete' } },
      { id: 'c', snippet: { scheduledStartTime: '2026-05-31T23:00:00Z' }, status: { lifeCycleStatus: 'live' } },
    ]);
    expect(items.every((i) => !('stale' in i))).toBe(true);
  });
});
