export const servers = ["CASる", "学祭準備室", "制作スタジオ", "OB・OG交流会"].map(
  (name, index) => {
    const id = String(index + 1);
    const category = (suffix: string, name: string) => ({
      id: id + suffix,
      kind: "category" as const,
      name,
      parentId: null,
      accessible: true,
    });
    const channel = (suffix: string, name: string, parent: string) => ({
      id: id + suffix,
      kind: "channel" as const,
      name,
      parentId: id + parent,
      accessible: true,
    });
    return {
      id,
      name,
      nodes: [
        category("00", "コミュニティ"),
        channel("01", "雑談", "00"),
        channel("02", "お知らせ", "00"),
        channel("03", "作品共有", "00"),
        category("10", "運営"),
        channel("11", "議事録", "10"),
        { ...channel("12", "春の展示会", "11"), kind: "thread" as const },
        channel("13", "運営相談", "10"),
        { ...channel("14", "会計", "10"), accessible: false },
        category("20", "プロジェクト"),
        channel("21", "開発", "20"),
        channel("22", "デザイン", "20"),
      ],
    };
  },
);
