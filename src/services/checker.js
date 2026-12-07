/**
 * Checker - Verifica el estado de múltiples plataformas simultáneamente
 */

const logger = require("../utils/logger");
const { config } = require("../config");
const { getPlatformState, updatePlatformState, resetPlatformState } = require("./stateManager");
const notifier = require("./notifier");

const checksInProgress = new Set();

/**
 * Obtiene el módulo de la plataforma indicada
 * @param {string} platform - kick, youtube
 * @returns {Object}
 */
function getPlatformModule(platform) {
    try {
        return require(`../platforms/${platform}`);
    } catch (error) {
        logger.error(`No se pudo cargar plataforma ${platform}: ${error.message}`);
        return null;
    }
}

function hasMeaningfulChanges(previousData, nextData) {
    if (!previousData || !nextData) {
        return true;
    }

    const fieldsToCompare = [
        "title",
        "category",
        "thumbnail",
        "url",
        "streamerName",
        "avatar",
    ];

    return fieldsToCompare.some((field) => previousData[field] !== nextData[field]);
}

/**
 * Chequea una plataforma específica
 * @param {string} platform - kick, youtube
 * @param {import('discord.js').Client} client
 * @returns {Promise<void>}
 */
async function checkPlatform(platform, client, isInitialCheck = false) {
    if (checksInProgress.has(platform)) {
        logger.debug(`Se omite comprobación concurrente de ${platform}`);
        return;
    }

    checksInProgress.add(platform);
    try {
        const platformConfig = config.platforms[platform];
        if (!platformConfig.enabled) {
            return;
        }

        const module = getPlatformModule(platform);
        if (!module) {
            return;
        }

        // Obtener credenciales según plataforma
        let credential;
        switch (platform) {
            case "kick":
                credential = platformConfig.username;
                break;
            case "youtube":
                credential = platformConfig.channelId;
                break;
        }

        if (!credential) {
            return;
        }

        // Obtener datos del stream / video
        const streamData = await module.getStreamData(credential);
        const platformState = getPlatformState(platform);

        if (platform === "youtube") {
            if (streamData.error) {
                logger.warn(`⚠️ [YOUTUBE] No se pudo consultar la playlist; se conservará el último video procesado.`);
                return;
            }

            if (!streamData.online) {
                logger.debug(`⚫ [YOUTUBE] No se encontraron videos recientes`);
                return;
            }

            const { recentUploads, ...latestVideo } = streamData;
            const uploads = Array.isArray(recentUploads) && recentUploads.length
                ? recentUploads
                : [latestVideo];
            const lastVideoId = platformState.streamData?.videoId;

            if (!lastVideoId) {
                logger.info(`🧭 [YOUTUBE] Último video guardado como referencia; no se enviará aviso al iniciar`);
                updatePlatformState(platform, {
                    streamData: latestVideo,
                    lastUpdate: new Date().toISOString(),
                });
                return;
            }

            const lastVideoIndex = uploads.findIndex((video) => video.videoId === lastVideoId);
            const unseenUploads = lastVideoIndex === -1
                ? uploads
                : uploads.slice(0, lastVideoIndex);

            if (lastVideoIndex === -1) {
                logger.warn(`⚠️ [YOUTUBE] El último video guardado no está entre los ${uploads.length} resultados recientes; recuperando los disponibles.`);
            }

            for (const video of unseenUploads.reverse()) {
                logger.info(`🟢 [YOUTUBE] Nuevo video: "${video.title}"`);
                await notifier.send(client, platform, video);
                updatePlatformState(platform, {
                    streamData: video,
                    lastUpdate: new Date().toISOString(),
                });
            }

            if (unseenUploads.length === 0) {
                logger.debug(`🧭 [YOUTUBE] No hay videos nuevos`);
            }
            return;
        }

        // Kick timestamps can change during an ongoing live, so only a confirmed offline period ends a session.
        if (streamData.online) {
            let messageId = platformState.messageId || null;
            let messageCreated = false;

            if (!platformState.online || !messageId) {
                logger.info(`🟢 [${platform.toUpperCase()}] ¡Nuevo directo! "${streamData.title}"`);
                messageId = await notifier.send(client, platform, streamData);
                messageCreated = true;
            }

            if (!messageCreated) {
                if (hasMeaningfulChanges(platformState.streamData, streamData)) {
                    logger.info(`🔄 [${platform.toUpperCase()}] Cambios detectados en el directo, actualizando mensaje ${messageId}`);
                    const editSucceeded = await notifier.edit(client, platform, messageId, streamData);
                    if (!editSucceeded) {
                        logger.warn(`⚠️ [${platform.toUpperCase()}] El aviso ${messageId} ya no existe; se publicará uno nuevo.`);
                        messageId = await notifier.send(client, platform, streamData);
                    }
                } else {
                    logger.debug(`🧭 [${platform.toUpperCase()}] Sin cambios relevantes en el directo`);
                }
            }
            updatePlatformState(platform, {
                online: true,
                offlineCount: 0,
                offlineSinceAt: null,
                messageId,
                streamData,
                startedAt: streamData.startedAt || platformState.startedAt || new Date().toISOString(),
                lastUpdate: new Date().toISOString(),
            });
            return;
        }

        if (!streamData.online && streamData.error) {
            if (platformState.online && platformState.offlineCount) {
                updatePlatformState(platform, {
                    offlineCount: 0,
                    offlineSinceAt: null,
                });
            }
            logger.warn(`⚠️ [${platform.toUpperCase()}] Error al consultar la API de ${platform}, no se marcará como desconectado.`);
            return;
        }

        if (!streamData.online && platformState.online) {
            logger.success(`🔴 [${platform.toUpperCase()}] Stream finalizado`);

            const offlineData = {
                ...platformState.streamData,
                online: false,
                endedAt: new Date().toISOString(),
                title: platformState.streamData?.title || "Directo finalizado",
                url: platformState.streamData?.url || `https://kick.com/${platformConfig.username}`,
                category: platformState.streamData?.category || "Sin categoría",
            };

            if (platformState.messageId) {
                const editSucceeded = await notifier.edit(client, platform, platformState.messageId, offlineData);
                if (!editSucceeded) {
                    logger.warn(`⚠️ [${platform.toUpperCase()}] El aviso ${platformState.messageId} ya no existe; se limpiará el estado del directo.`);
                }
            }

            resetPlatformState(platform);
            return;
        }
    } catch (error) {
        logger.error(`Error en checker (${platform}): ${error.message}`);
        if (config.debug) {
            console.error(error);
        }
    } finally {
        checksInProgress.delete(platform);
    }
}

/**
 * Chequea TODAS las plataformas configuradas en paralelo
 * @param {import('discord.js').Client} client
 */
async function checkAllPlatforms(client, isInitialCheck = false) {
    const enabledPlatforms = Object.keys(config.platforms)
        .filter(p => config.platforms[p].enabled);

    // Ejecutar checks en paralelo
    await Promise.all(
        enabledPlatforms.map(platform => checkPlatform(platform, client, isInitialCheck))
    );
}

module.exports = checkAllPlatforms;
module.exports.checkAllPlatforms = checkAllPlatforms;
module.exports.checkPlatform = checkPlatform;
