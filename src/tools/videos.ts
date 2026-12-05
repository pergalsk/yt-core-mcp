import type { youtube_v3 } from '@googleapis/youtube';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { loadConfig } from '../config.js';
import { openGuardedFile } from '../files/file-guard.js';
import { defined } from '../util/defined.js';
import { OVERWRITE, READ_ONLY } from './annotations.js';
import { confirmPrivacy } from './confirm.js';
import { jsonResult, runTool, untrustedResult } from './result.js';
import { description, languageCode, maxResults, pageToken, tags, title, videoId } from './schemas.js';
import type { YouTubeFactory } from './youtube.js';

/** Uploads a JPEG/PNG (≤2 MB, read via the file guard) as the video's custom thumbnail. */
export async function setThumbnail(
  api: youtube_v3.Youtube,
  id: string,
  path: string,
): Promise<youtube_v3.Schema$ThumbnailSetResponse> {
  const file = await openGuardedFile(path, 'thumbnail');
  try {
    const res = await api.thumbnails.set({
      videoId: id,
      media: { mimeType: file.mimeType, body: file.handle.createReadStream({ start: 0, autoClose: false }) },
    });
    return res.data;
  } finally {
    await file.handle.close();
  }
}

/** Extra Studio settings, shared by video_update, video_upload and the live broadcast tools. */
export const videoSettings = {
  defaultAudioLanguage: languageCode.optional().describe('Language spoken in the video / broadcast, e.g. "sk".'),
  license: z.enum(['youtube', 'creativeCommon']).optional().describe('Video license.'),
  containsSyntheticMedia: z
    .boolean()
    .optional()
    .describe('Altered or synthetic (AI) content that looks real (the Studio "altered content" answer).'),
  hasPaidProductPlacement: z
    .boolean()
    .optional()
    .describe('Contains paid promotion (product placement, sponsorship, endorsement).'),
  recordingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('Recording date, YYYY-MM-DD.'),
  brandPartner: z
    .union([z.string().regex(/^@[\w.-]{3,30}$/), z.string().regex(/^UC[\w-]{22}$/), z.null()])
    .optional()
    .describe('Brand partner channel: @handle or channel id (UC...). null removes it.'),
};

export interface VideoSettings {
  defaultAudioLanguage?: string | undefined;
  license?: 'youtube' | 'creativeCommon' | undefined;
  containsSyntheticMedia?: boolean | undefined;
  hasPaidProductPlacement?: boolean | undefined;
  recordingDate?: string | undefined;
  brandPartner?: string | null | undefined;
}

/** Parts that hold only one setting: sent as they are, no need to merge with current values. */
export function settingsParts(s: VideoSettings): { body: youtube_v3.Schema$Video; part: string[] } {
  const body: youtube_v3.Schema$Video = {};
  const part: string[] = [];
  if (s.hasPaidProductPlacement !== undefined) {
    body.paidProductPlacementDetails = { hasPaidProductPlacement: s.hasPaidProductPlacement };
    part.push('paidProductPlacementDetails');
  }
  if (s.recordingDate !== undefined) {
    body.recordingDetails = { recordingDate: `${s.recordingDate}T00:00:00.000Z` };
    part.push('recordingDetails');
  }
  if (s.brandPartner !== undefined) {
    // An empty object removes the partner. A handle is input only; YouTube returns the channel id.
    body.brandPartner =
      s.brandPartner === null ? {} : s.brandPartner.startsWith('@') ? { channelHandle: s.brandPartner } : { channelId: s.brandPartner };
    part.push('brandPartner');
  }
  return { body, part };
}

export interface VideoPatch extends VideoSettings {
  title?: string | undefined;
  description?: string | undefined;
  tags?: string[] | undefined;
  categoryId?: string | undefined;
  defaultLanguage?: string | undefined;
  privacyStatus?: 'public' | 'unlisted' | 'private' | undefined;
  madeForKids?: boolean | undefined;
}

/**
 * Safe partial update. videos.update resets every omitted field of a sent part,
 * so we fetch the current video, merge the patch into its writable fields and
 * send only the parts that changed. `beforeUpdate` runs after the fetch and can throw to cancel.
 */
export async function updateVideo(
  api: youtube_v3.Youtube,
  id: string,
  patch: VideoPatch,
  beforeUpdate?: (current: youtube_v3.Schema$Video) => Promise<void>,
): Promise<youtube_v3.Schema$Video> {
  const { privacyStatus, madeForKids, license, containsSyntheticMedia, ...rest } = patch;
  const { hasPaidProductPlacement, recordingDate, brandPartner, ...snippetPatch } = rest;
  const extra = settingsParts({ hasPaidProductPlacement, recordingDate, brandPartner });
  const snippetChanged = Object.values(snippetPatch).some((v) => v !== undefined);
  const statusChanged = [privacyStatus, madeForKids, license, containsSyntheticMedia].some((v) => v !== undefined);
  if (!snippetChanged && !statusChanged && extra.part.length === 0) throw new Error('Nothing to update.');

  const current = (await api.videos.list({ part: ['snippet', 'status'], id: [id] })).data.items?.[0];
  if (!current?.snippet || !current.status) throw new Error(`Video ${id} not found or not owned by you.`);
  await beforeUpdate?.(current);

  const body: youtube_v3.Schema$Video = { id };
  const part: string[] = [];
  if (snippetChanged) {
    const s = current.snippet;
    body.snippet = defined({
      title: snippetPatch.title ?? s.title,
      description: snippetPatch.description ?? s.description,
      tags: snippetPatch.tags ?? s.tags,
      categoryId: snippetPatch.categoryId ?? s.categoryId,
      defaultLanguage: snippetPatch.defaultLanguage ?? s.defaultLanguage,
      defaultAudioLanguage: snippetPatch.defaultAudioLanguage ?? s.defaultAudioLanguage,
    });
    part.push('snippet');
  }
  if (statusChanged) {
    const s = current.status;
    const privacy = privacyStatus ?? s.privacyStatus;
    body.status = defined({
      privacyStatus: privacy,
      // A scheduled publish time is only allowed on private videos.
      publishAt: privacy === 'private' ? s.publishAt : null,
      embeddable: s.embeddable,
      license: license ?? s.license,
      publicStatsViewable: s.publicStatsViewable,
      selfDeclaredMadeForKids: madeForKids ?? s.selfDeclaredMadeForKids,
      containsSyntheticMedia: containsSyntheticMedia ?? s.containsSyntheticMedia,
    });
    part.push('status');
  }
  Object.assign(body, extra.body);
  part.push(...extra.part);

  return (await api.videos.update({ part, requestBody: body })).data;
}

export function registerVideoTools(server: McpServer, yt: YouTubeFactory): void {
  server.registerTool(
    'video_set_thumbnail',
    {
      title: 'Set video thumbnail',
      description:
        'Replaces the custom thumbnail of your video (YouTube Data API thumbnails.set). ' +
        'The file must be JPEG or PNG, max 2 MB, inside the media folder (YT_CORE_MCP_MEDIA_ROOT). Costs 50 quota units. ' +
        'Needs the `core` permission group.',
      inputSchema: {
        videoId,
        path: z.string().min(1).max(1000).describe('Image path, absolute or relative to the media folder.'),
      },
      annotations: OVERWRITE,
    },
    (args) =>
      runTool(async () => {
        const data = await setThumbnail(yt('core'), args.videoId, args.path);
        return jsonResult({ videoId: args.videoId, thumbnails: data.items });
      }),
  );

  server.registerTool(
    'video_update',
    {
      title: 'Update video',
      description:
        'Changes title, description, tags, category, privacy, made-for-kids, audio language, license, altered (AI) content, ' +
        'paid promotion, recording date or brand partner of your video. Only the given fields change; ' +
        'the rest is kept (fetch → merge → videos.update). WARNING: privacyStatus public makes the video visible to ' +
        'everyone. Costs ~51 quota units. ' +
        'Needs the `core` permission group.',
      inputSchema: {
        videoId,
        title: title.optional(),
        description: description.optional(),
        tags: tags.optional().describe('Replaces all tags. Max 500 characters in total.'),
        categoryId: z.string().regex(/^\d+$/).optional().describe('Numeric category id (see categories_list).'),
        privacyStatus: z.enum(['public', 'unlisted', 'private']).optional(),
        madeForKids: z.boolean().optional().describe('Self-declared made for kids (the Studio audience answer).'),
        ...videoSettings,
      },
      annotations: OVERWRITE,
    },
    ({ videoId: id, ...patch }) =>
      runTool(async () => {
        const v = await updateVideo(yt('core'), id, patch, (current) =>
          confirmPrivacy(server, `video "${current.snippet?.title ?? id}" (${id})`, patch.privacyStatus, current.status?.privacyStatus),
        );
        return untrustedResult({ id: v.id, snippet: v.snippet, status: v.status });
      }),
  );

  server.registerTool(
    'video_get',
    {
      title: 'Get videos',
      description:
        'Gets details and statistics of up to 50 videos by id (YouTube Data API videos.list). Costs 1 quota unit. ' +
        'Needs the `core` permission group.',
      inputSchema: { ids: z.array(videoId).min(1).max(50) },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool(async () => {
        const res = await yt('core').videos.list({
          part: ['snippet', 'status', 'statistics', 'contentDetails', 'paidProductPlacementDetails', 'recordingDetails', 'brandPartner'],
          id: args.ids,
        });
        return untrustedResult(
          (res.data.items ?? []).map((v) => ({
            id: v.id,
            title: v.snippet?.title,
            description: v.snippet?.description,
            tags: v.snippet?.tags,
            categoryId: v.snippet?.categoryId,
            channelId: v.snippet?.channelId,
            channelTitle: v.snippet?.channelTitle,
            publishedAt: v.snippet?.publishedAt,
            privacyStatus: v.status?.privacyStatus,
            publishAt: v.status?.publishAt,
            defaultAudioLanguage: v.snippet?.defaultAudioLanguage,
            license: v.status?.license,
            hasPaidProductPlacement: v.paidProductPlacementDetails?.hasPaidProductPlacement,
            recordingDate: v.recordingDetails?.recordingDate,
            brandPartnerChannelId: v.brandPartner?.channelId,
            duration: v.contentDetails?.duration,
            viewCount: v.statistics?.viewCount,
            likeCount: v.statistics?.likeCount,
            commentCount: v.statistics?.commentCount,
          })),
        );
      }),
  );

  server.registerTool(
    'video_list',
    {
      title: 'List my videos',
      description:
        'Lists videos uploaded to your channel, newest first, including private ones (uploads playlist). Costs 2 quota units. ' +
        'Needs the `core` permission group.',
      inputSchema: { maxResults, pageToken },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool(async () => {
        const api = yt('core');
        const channel = (await api.channels.list({ part: ['contentDetails'], mine: true })).data.items?.[0];
        const uploads = channel?.contentDetails?.relatedPlaylists?.uploads;
        if (!uploads) throw new Error('No YouTube channel found for this account.');
        const res = await api.playlistItems.list({
          part: ['snippet', 'status', 'contentDetails'],
          playlistId: uploads,
          maxResults: args.maxResults,
          ...(args.pageToken ? { pageToken: args.pageToken } : {}),
        });
        return untrustedResult({
          nextPageToken: res.data.nextPageToken ?? null,
          items: (res.data.items ?? []).map((i) => ({
            id: i.snippet?.resourceId?.videoId,
            title: i.snippet?.title,
            publishedAt: i.contentDetails?.videoPublishedAt,
            privacyStatus: i.status?.privacyStatus,
          })),
        });
      }),
  );

  server.registerTool(
    'channel_get',
    {
      title: 'Get channel',
      description:
        'Gets details and statistics of your channel, or of a channel by id (channels.list). Costs 1 quota unit. ' +
        'Needs the `core` permission group.',
      inputSchema: {
        channelId: z.string().regex(/^UC[\w-]{22}$/).optional().describe('Channel id; omit for your own channel.'),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool(async () => {
        const res = await yt('core').channels.list({
          part: ['snippet', 'statistics', 'contentDetails'],
          ...(args.channelId ? { id: [args.channelId] } : { mine: true }),
        });
        const c = res.data.items?.[0];
        if (!c) throw new Error('Channel not found.');
        return untrustedResult({
          id: c.id,
          title: c.snippet?.title,
          description: c.snippet?.description,
          customUrl: c.snippet?.customUrl,
          country: c.snippet?.country,
          publishedAt: c.snippet?.publishedAt,
          subscriberCount: c.statistics?.subscriberCount,
          videoCount: c.statistics?.videoCount,
          viewCount: c.statistics?.viewCount,
          uploadsPlaylistId: c.contentDetails?.relatedPlaylists?.uploads,
        });
      }),
  );

  server.registerTool(
    'categories_list',
    {
      title: 'List video categories',
      description:
        'Lists video categories for a region (videoCategories.list). Costs 1 quota unit. ' +
        'Needs the `core` permission group.',
      inputSchema: {
        regionCode: z.string().regex(/^[A-Za-z]{2}$/).default(loadConfig().region).describe('ISO 3166-1 alpha-2 country code.'),
      },
      annotations: READ_ONLY,
    },
    (args) =>
      runTool(async () => {
        const res = await yt('core').videoCategories.list({ part: ['snippet'], regionCode: args.regionCode });
        return untrustedResult(
          (res.data.items ?? []).map((c) => ({ id: c.id, title: c.snippet?.title, assignable: c.snippet?.assignable })),
        );
      }),
  );
}
