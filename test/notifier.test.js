const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { afterEach, test } = require("node:test");

const notifierPath = path.resolve(__dirname, "../src/services/notifier.js");
const mockPaths = [
    path.resolve(__dirname, "../src/utils/logger.js"),
    path.resolve(__dirname, "../src/config.js"),
    path.resolve(__dirname, "../src/embeds/liveEmbed.js"),
    path.resolve(__dirname, "../src/embeds/offlineEmbed.js"),
    path.resolve(__dirname, "../src/embeds/youtubeVideoEmbed.js"),
    path.resolve(__dirname, "../src/utils/colors.js"),
];

function installMock(filePath, exports) {
    const mockedModule = new Module(filePath);
    mockedModule.filename = filePath;
    mockedModule.loaded = true;
    mockedModule.exports = exports;
    require.cache[filePath] = mockedModule;
}

function createHarness(fetchMessage) {
    installMock(mockPaths[0], { error() {}, warn() {}, success() {}, debug() {}, info() {} });
    installMock(mockPaths[1], {
        config: { discord: { directosChannelId: "channel-id" } },
    });
    installMock(mockPaths[2], () => ({
        content: "live",
        embeds: [{ title: "Live" }],
        files: [],
    }));
    installMock(mockPaths[3], () => ({}));
    installMock(mockPaths[4], () => ({}));
    installMock(mockPaths[5], { PLATFORM_REACTION: {} });

    let editPayload;
    const channel = {
        messages: {
            fetch: async (messageId) => {
                if (fetchMessage) {
                    return fetchMessage(messageId);
                }
                return {
                    edit: async (payload) => {
                        editPayload = payload;
                    },
                };
            },
        },
    };
    const notifier = require(notifierPath);
    const client = {
        channels: { fetch: async () => channel },
    };

    return {
        notifier,
        client,
        get editPayload() {
            return editPayload;
        },
    };
}

afterEach(() => {
    delete require.cache[notifierPath];
    for (const filePath of mockPaths) {
        delete require.cache[filePath];
    }
});

test("editing a Discord message reports success", async () => {
    const harness = createHarness();

    const result = await harness.notifier.edit(harness.client, "kick", "message-id", {
        online: true,
    });

    assert.equal(result, true);
    assert.equal(harness.editPayload.content, "live");
    assert.deepEqual(harness.editPayload.allowedMentions, { parse: [] });
});

test("a deleted Discord message is reported as missing", async () => {
    const missingMessageError = Object.assign(new Error("Unknown Message"), { code: 10008 });
    const harness = createHarness(async () => {
        throw missingMessageError;
    });

    const result = await harness.notifier.edit(harness.client, "kick", "deleted-id", {
        online: true,
    });

    assert.equal(result, false);
});

test("transient Discord edit errors are thrown so the checker can retry", async () => {
    const discordError = new Error("Discord unavailable");
    const harness = createHarness(async () => {
        throw discordError;
    });

    await assert.rejects(
        harness.notifier.edit(harness.client, "kick", "message-id", { online: true }),
        (error) => error === discordError
    );
});
