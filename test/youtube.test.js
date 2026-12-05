const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { afterEach, test } = require("node:test");

const youtubePath = path.resolve(__dirname, "../src/platforms/youtube.js");
const mockPaths = [
    require.resolve("axios", { paths: [path.resolve(__dirname, "..")] }),
    path.resolve(__dirname, "../src/config.js"),
    path.resolve(__dirname, "../src/utils/logger.js"),
];

function installMock(filePath, exports) {
    const mockedModule = new Module(filePath);
    mockedModule.filename = filePath;
    mockedModule.loaded = true;
    mockedModule.exports = exports;
    require.cache[filePath] = mockedModule;
}

function createHarness(responses) {
    const requests = [];
    installMock(mockPaths[0], {
        create: () => ({
            get: async (url) => {
                requests.push(url);
                const response = responses[requests.length - 1];
                if (response instanceof Error) {
                    throw response;
                }
                return { data: response };
            },
        }),
    });
    installMock(mockPaths[1], {
        config: {
            platforms: {
                youtube: { apiKey: "test-key" },
            },
        },
    });
    installMock(mockPaths[2], {
        error() {},
    });
    delete require.cache[youtubePath];

    return {
        youtube: require(youtubePath),
        requests,
    };
}

afterEach(() => {
    delete require.cache[youtubePath];
    for (const filePath of mockPaths) {
        delete require.cache[filePath];
    }
});

test("YouTube fetches the latest 50 uploads and returns them newest-first", async () => {
    const harness = createHarness([
        {
            items: [{
                snippet: {
                    title: "ElSteve",
                    thumbnails: { default: { url: "https://example.com/avatar.jpg" } },
                },
                contentDetails: {
                    relatedPlaylists: { uploads: "uploads-playlist" },
                },
            }],
        },
        {
            items: [
                {
                    snippet: {
                        resourceId: { videoId: "newest" },
                        title: "Newest",
                    },
                },
                {
                    snippet: {
                        resourceId: { videoId: "older" },
                        title: "Older",
                    },
                },
            ],
        },
    ]);

    const result = await harness.youtube.getStreamData("channel-id");

    assert.equal(result.videoId, "newest");
    assert.deepEqual(result.recentUploads.map((video) => video.videoId), ["newest", "older"]);
    assert.match(harness.requests[1], /maxResults=50/);
});

test("YouTube API failures are reported separately from an empty playlist", async () => {
    const harness = createHarness([
        {
            items: [{
                snippet: { title: "ElSteve" },
                contentDetails: {
                    relatedPlaylists: { uploads: "uploads-playlist" },
                },
            }],
        },
        new Error("YouTube unavailable"),
    ]);

    const result = await harness.youtube.getStreamData("channel-id");

    assert.equal(result.online, false);
    assert.equal(result.error, true);
    assert.deepEqual(result.recentUploads, []);
});
