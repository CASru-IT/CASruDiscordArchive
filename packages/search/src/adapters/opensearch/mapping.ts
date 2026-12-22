const keyword = { type: "keyword" };
const date = { type: "date" };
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
      erased: { type: "boolean" },
      guildId: keyword,
      channelId: keyword,
      author: keyword,
      createdAt: date,
      deletedAt: date,
      current: { type: "integer" },
      versions: {
        type: "nested",
        dynamic: "strict",
        properties: {
          revision: { type: "integer" },
          at: date,
          content: text,
          files: {
            type: "nested",
            dynamic: "strict",
            properties: { id: keyword, name: text, size: { type: "long" } },
          },
        },
      },
    },
  },
};
