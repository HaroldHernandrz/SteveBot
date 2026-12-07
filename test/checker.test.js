const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { afterEach, test } = require("node:test");

const checkerPath = path.resolve(__dirname, "../src/services/checker.js");
const mockPaths = [
    path.resolve(__dirname, "../src/config.js"),
    path.resolve(__dirname, "../src/services/stateManager.js"),
    path.resolve(__dirname, "../src/services/notifier.js"),
    path.resolve(__dirname, "../src/utils/logger.js"),
    path.resolve(__dirname, "../src/platforms/kick.js"),
    path.resolve(__dirname, "../src/platforms/youtube.js"),
];

function installMock(filePath, exports) {
    const mockedModule = new Module(filePath);
    mockedModule.filename = filePath;
    mockedModule.loaded = true;
    mockedModule.exports = exports;
    require.cache[filePath] = mockedModule;
}

function createHarness(initialState, platform = "kick") {
    let state = { ...initialState };
    let streamData = platform === "youtube" ? {
        online: true,
        platform: "YouTube",
        streamerName: "ElSteve",
        title: "Video",
        url: "https://www.youtube.com/watch?v=video-1",
        videoId: "video-1",
        recentUploads: [],
    } : {
        online: true,
        platform: "Kick",
        streamerName: "ElSteve",
        title: "Directo",
        url: "https://kick.com/elsteve",
        category: "Just Chatting",
        startedAt: "2026-11-24T00:00:00Z",
    };
    let sendCount = 0;
    let failSendAt = null;
    const sends = [];
    const edits = [];

    installMock(mockPaths[0], {
        config: {
            platforms: {
                kick: { enabled: platform === "kick", username: "elsteve" },
                youtube: { enabled: platform === "youtube", channelId: "channel-id" },
            },
            updateInterval: 30000,
            debug: false,
        },
    });
    installMock(mockPaths[1], {
        getPlatformState: () => ({ ...state }),
        updatePlatformState: (_platform, updates) => {
            state = { ...state, ...updates };
            return state;
        },
        resetPlatformState: () => {
            state = {
                online: false,
                messageId: null,
                streamData: null,
                startedAt: null,
                lastUpdate: null,
                offlineCount: 0,
                offlineSinceAt: null,
            };
        },
    });
    let editResult = true;
    let editError = null;
    installMock(mockPaths[2], {
        send: async (_client, sentPlatform, data) => {
            sendCount += 1;
            if (sendCount === failSendAt) {
                throw new Error("Discord unavailable");
            }
            sends.push({ platform: sentPlatform, data });
            return `message-${sendCount}`;
        },
        edit: async (_client, _platform, messageId, data) => {
            edits.push({ messageId, data });
            if (editError) {
                throw editError;
            }
            return editResult;
        },
    });
    installMock(mockPaths[3], {
        info() {},
        success() {},
        warn() {},
        error() {},
        debug() {},
    });
    const platformMock = {
        getStreamData: async () => streamData,
    };
    installMock(mockPaths[4], platformMock);
    installMock(mockPaths[5], platformMock);
    delete require.cache[checkerPath];

    return {
        checker: require(checkerPath),
        get state() {
            return state;
        },
        set state(nextState) {
            state = nextState;
        },
        set streamData(nextData) {
            streamData = nextData;
        },
        set failSendAt(sendNumber) {
            failSendAt = sendNumber;
        },
        set editResult(result) {
            editResult = result;
        },
        set editError(error) {
            editError = error;
        },
        get sendCount() {
            return sendCount;
        },
        sends,
        edits,
    };
}

afterEach(() => {
    delete require.cache[checkerPath];
    for (const filePath of mockPaths) {
        delete require.cache[filePath];
    }
});

test("Kick closes the live message on the first valid offline result", async () => {
    const harness = createHarness({
        online: true,
        messageId: "existing-message",
        streamData: {
            title: "Directo",
            streamerName: "ElSteve",
            category: "Just Chatting",
            url: "https://kick.com/elsteve",
            avatar: null,
            thumbnail: null,
            startedAt: "2026-11-24T00:00:00Z",
        },
        startedAt: "2026-11-24T00:00:00Z",
        offlineCount: 0,
        offlineSinceAt: null,
    });
    const client = {};

    harness.streamData = { online: false };
    await harness.checker.checkPlatform("kick", client);
    assert.equal(harness.state.online, false);
    assert.equal(harness.edits.length, 1);
    assert.equal(harness.edits[0].messageId, "existing-message");
    assert.equal(harness.edits[0].data.online, false);

    harness.streamData = {
        online: true,
        platform: "Kick",
        streamerName: "ElSteve",
        title: "Nuevo directo",
        url: "https://kick.com/elsteve",
        category: "Just Chatting",
        avatar: null,
        thumbnail: null,
        startedAt: "2026-11-24T01:00:00Z",
    };
    await harness.checker.checkPlatform("kick", client);
    assert.equal(harness.state.online, true);
    assert.equal(harness.sendCount, 1, "a new stream after going offline should still be announced");
});

test("startup publishes a fresh message instead of adopting an old active embed", async () => {
    const harness = createHarness({
        online: false,
        messageId: "stale-message-id",
        streamData: { title: "Directo viejo" },
    });

    await harness.checker.checkPlatform("kick", {}, true);

    assert.equal(harness.sendCount, 1);
    assert.equal(harness.state.online, true);
    assert.equal(harness.state.messageId, "message-1");
    assert.equal(harness.edits.length, 0);
});

test("Kick retries the announcement when saved state says online but has no message ID", async () => {
    const harness = createHarness({
        online: true,
        messageId: null,
        streamData: { title: "Directo anterior" },
    });

    await harness.checker.checkPlatform("kick", {});

    assert.equal(harness.sendCount, 1);
    assert.equal(harness.state.messageId, "message-1");
    assert.equal(harness.state.online, true);
});

test("Kick retries a transient Discord edit failure without advancing saved stream data", async () => {
    const harness = createHarness({
        online: true,
        messageId: "existing-message",
        streamData: { title: "Título anterior" },
    });
    harness.streamData = {
        online: true,
        platform: "Kick",
        streamerName: "ElSteve",
        title: "Título actualizado",
        url: "https://kick.com/elsteve",
        category: "Just Chatting",
    };
    harness.editError = new Error("Discord unavailable");

    await harness.checker.checkPlatform("kick", {});
    assert.equal(harness.state.streamData.title, "Título anterior");
    assert.equal(harness.state.messageId, "existing-message");

    harness.editError = null;
    await harness.checker.checkPlatform("kick", {});
    assert.equal(harness.edits.length, 2);
    assert.equal(harness.state.streamData.title, "Título actualizado");
});

test("Kick sends a replacement if the saved Discord message was deleted", async () => {
    const harness = createHarness({
        online: true,
        messageId: "deleted-message",
        streamData: { title: "Título anterior" },
    });
    harness.streamData = {
        online: true,
        platform: "Kick",
        streamerName: "ElSteve",
        title: "Título actualizado",
        url: "https://kick.com/elsteve",
        category: "Just Chatting",
    };
    harness.editResult = false;

    await harness.checker.checkPlatform("kick", {});

    assert.equal(harness.sendCount, 1);
    assert.equal(harness.state.messageId, "message-1");
    assert.equal(harness.state.streamData.title, "Título actualizado");
});

test("Kick API errors reset pending offline confirmation", async () => {
    const harness = createHarness({
        online: true,
        messageId: "existing-message",
        streamData: { title: "Directo" },
        offlineCount: 3,
        offlineSinceAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });
    harness.streamData = { online: false, error: true };

    await harness.checker.checkPlatform("kick", {});

    assert.equal(harness.state.online, true);
    assert.equal(harness.state.offlineCount, 0);
    assert.equal(harness.state.offlineSinceAt, null);
    assert.equal(harness.edits.length, 0);
});

test("YouTube catches up unseen uploads oldest-first and persists each sent video", async () => {
    const harness = createHarness({
        online: false,
        streamData: { videoId: "video-1" },
    }, "youtube");
    harness.streamData = {
        online: true,
        videoId: "video-3",
        title: "Video 3",
        recentUploads: [
            { videoId: "video-3", title: "Video 3" },
            { videoId: "video-2", title: "Video 2" },
            { videoId: "video-1", title: "Video 1" },
        ],
    };

    await harness.checker.checkPlatform("youtube", {});

    assert.deepEqual(harness.sends.map(({ data }) => data.videoId), ["video-2", "video-3"]);
    assert.equal(harness.state.streamData.videoId, "video-3");

    await harness.checker.checkPlatform("youtube", {});
    assert.equal(harness.sends.length, 2, "already processed uploads must not be sent again");
});

test("YouTube API failures preserve the last processed video", async () => {
    const harness = createHarness({
        online: true,
        streamData: { videoId: "last-good-video" },
    }, "youtube");
    harness.streamData = { online: false, error: true };

    await harness.checker.checkPlatform("youtube", {});

    assert.equal(harness.state.streamData.videoId, "last-good-video");
    assert.equal(harness.sends.length, 0);
});

test("YouTube resumes after a Discord send failure without duplicating successful alerts", async () => {
    const harness = createHarness({
        online: false,
        streamData: { videoId: "video-1" },
    }, "youtube");
    harness.streamData = {
        online: true,
        videoId: "video-3",
        title: "Video 3",
        recentUploads: [
            { videoId: "video-3", title: "Video 3" },
            { videoId: "video-2", title: "Video 2" },
            { videoId: "video-1", title: "Video 1" },
        ],
    };
    harness.failSendAt = 2;

    await harness.checker.checkPlatform("youtube", {});
    assert.equal(harness.state.streamData.videoId, "video-2");

    harness.failSendAt = null;
    await harness.checker.checkPlatform("youtube", {});

    assert.deepEqual(harness.sends.map(({ data }) => data.videoId), ["video-2", "video-3"]);
});

test("YouTube startup records the current upload without notifying it", async () => {
    const harness = createHarness({
        online: false,
        streamData: null,
    }, "youtube");
    harness.streamData = {
        online: true,
        videoId: "existing-video",
        title: "Existing video",
        recentUploads: [
            { videoId: "existing-video", title: "Existing video" },
        ],
    };

    await harness.checker.checkPlatform("youtube", {}, true);

    assert.equal(harness.sends.length, 0);
    assert.equal(harness.state.streamData.videoId, "existing-video");
});
