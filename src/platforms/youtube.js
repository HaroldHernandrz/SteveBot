/**
 * YouTube Uploads API Integration
 * Obtiene el último video subido de un canal de YouTube
 */

const axios = require("axios");
const logger = require("../utils/logger");
const { config } = require("../config");

const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const RECENT_UPLOADS_LIMIT = 50;

const httpClient = axios.create({
    timeout: 10000,
    headers: {
        Accept: "application/json",
    },
});

// Cache de información del canal
let channelCache = {
    avatar: null,
    name: null,
    uploadsPlaylist: null,
};

/**
 * Obtiene la información del canal (solo una vez)
 */
async function getChannelInfo(channelId) {
    if (
        channelCache.avatar &&
        channelCache.name &&
        channelCache.uploadsPlaylist
    ) {
        return channelCache;
    }

    const { data } = await httpClient.get(
        `${YOUTUBE_API_BASE}/channels?part=snippet,contentDetails&id=${channelId}&key=${config.platforms.youtube.apiKey}`
    );

    const channel = data.items?.[0];

    if (!channel) {
        throw new Error("Canal no encontrado");
    }

    channelCache = {
        avatar: channel.snippet?.thumbnails?.default?.url || null,
        name: channel.snippet?.title || "YouTube",
        uploadsPlaylist:
            channel.contentDetails?.relatedPlaylists?.uploads || null,
    };

    return channelCache;
}

/**
 * Obtiene los videos más recientes de la playlist de uploads
 */
async function getRecentUploads(channelId, channelInfo = null) {
    const resolvedChannelInfo = channelInfo || await getChannelInfo(channelId);

    if (!resolvedChannelInfo.uploadsPlaylist) {
        return [];
    }

    const { data } = await httpClient.get(
        `${YOUTUBE_API_BASE}/playlistItems?part=snippet&playlistId=${resolvedChannelInfo.uploadsPlaylist}&maxResults=${RECENT_UPLOADS_LIMIT}&key=${config.platforms.youtube.apiKey}`
    );

    return data.items || [];
}

/**
 * Convierte un elemento de la playlist en datos de notificación
 */
function toVideoData(item, channelInfo) {
    const snippet = item.snippet || {};
    const videoId = snippet.resourceId?.videoId;

    if (!videoId) {
        return null;
    }

    const thumbnail =
        snippet.thumbnails?.maxres?.url ||
        snippet.thumbnails?.high?.url ||
        snippet.thumbnails?.medium?.url ||
        snippet.thumbnails?.default?.url ||
        null;

    return {
        online: true,
        platform: "YouTube",
        streamerName: channelInfo.name,
        avatar: channelInfo.avatar,
        title: snippet.title || "Nuevo video",
        url: `https://www.youtube.com/watch?v=${videoId}`,
        category: "YouTube",
        viewers: 0,
        thumbnail,
        videoId,
        publishedAt: snippet.publishedAt || null,
        description: snippet.description || "",
    };
}

/**
 * Obtiene los datos de los videos recientes del canal
 */
async function getStreamData(channelId) {
    try {
        const channelInfo = await getChannelInfo(channelId);
        const recentUploads = await getRecentUploads(channelId, channelInfo);
        const videos = recentUploads
            .map((item) => toVideoData(item, channelInfo))
            .filter(Boolean);

        if (!videos.length) {
            return {
                online: false,
                platform: "YouTube",
                streamerName: channelInfo.name,
                avatar: channelInfo.avatar,
                title: null,
                url: `https://www.youtube.com/channel/${channelId}`,
                category: null,
                viewers: 0,
                thumbnail: null,
                videoId: null,
                publishedAt: null,
                description: null,
                recentUploads: [],
            };
        }

        return {
            ...videos[0],
            recentUploads: videos,
        };
    } catch (error) {
        logger.error(`Error obteniendo videos de YouTube (${channelId}): ${error.message}`);

        return {
            online: false,
            error: true,
            platform: "YouTube",
            streamerName: "YouTube",
            avatar: null,
            title: null,
            url: `https://www.youtube.com/channel/${channelId}`,
            category: null,
            viewers: 0,
            thumbnail: null,
            videoId: null,
            publishedAt: null,
            description: null,
            recentUploads: [],
        };
    }
}

module.exports = { getStreamData };