const keyword = { type: "keyword" };
const date = { type: "date" };
const boolean = { type: "boolean" };
const text = {
  type: "text",
  analyzer: "kuromoji",
  fields: { raw: { type: "keyword", ignore_above: 8191 } },
};
export const definition = {
  settings: { number_of_shards: 1, number_of_replicas: 0 },
  mappings: {
    dynamic: "strict",
    properties: {
      id: keyword,
      erased: boolean,
      guildId: keyword,
      channelId: keyword,
      author: keyword,
      createdAt: date,
      deletedAt: date,
      current: { type: "integer" },
      contentPattern: { type: "wildcard", doc_values: false },
      contentPatternUnsafe: boolean,
      versions: {
        type: "nested",
        dynamic: "strict",
        properties: {
          revision: { type: "integer" },
          current: boolean,
          id: keyword,
          author: keyword,
          createdAt: date,
          edited: boolean,
          deleted: boolean,
          at: date,
          content: text,
          contentExact: keyword,
          contentLong: boolean,
          contentFingerprint: keyword,
          files: {
            type: "nested",
            dynamic: "strict",
            properties: {
              id: keyword,
              name: text,
              size: { type: "long" },
              extensions: keyword,
            },
          },
        },
      },
    },
  },
};
