import { useState } from "react";
import { CrossfadeText } from "../components/CrossfadeText";

const templates = [
  [
    "告知文",
    `【投稿の記録について】[開始日]から、[目的]のため[対象の場所・過去ログの範囲]の投稿と添付などを保存します。非公開の場所も対象に含まれる場合があります。編集前や削除後の内容も残り、管理者が閲覧できます。
詳細は[プライバシーポリシーのURL]をご覧ください。訂正・削除のご相談は[窓口]へお願いします。`,
  ],
  [
    "プライバシーポリシー",
    `[団体名]の記録に関するプライバシーポリシー（[更新日]）

目的と対象
[具体的な目的]のため、[サーバー・対象チャンネル・非公開の場所・過去ログの範囲]を記録します。

保存する情報
投稿本文、投稿者名・ID、投稿時刻、編集履歴、リアクション、添付ファイルなどを[保存条件]に従って保存します。Discord で削除した投稿も記録に残ります。

閲覧と外部送信
管理パスワードを持つ[担当者の範囲]が全記録を閲覧できます。ZIP の持ち出しは[用途・共有範囲]に限ります。外部 AI などへの送信は[利用の有無・送信先・目的・送信する情報・保存条件]のとおりです。

保存期間
[期間または判断基準]に従い、不要になった記録は削除します。バックアップや書き出した複製は[保管期間と削除方法]に従って扱います。

問い合わせ
閲覧・訂正・削除のご依頼は[連絡先・申請方法]までお寄せください。[本人確認方法]で確認後、対応内容をお知らせします。`,
  ],
] as const;

function Template({ title, text }: { title: string; text: string }) {
  const [status, setStatus] = useState("");
  async function copy() {
    setStatus("コピー中…");
    try {
      await navigator.clipboard.writeText(text);
      setStatus("コピーしました");
    } catch {
      setStatus("本文を選択して手動でコピーしてください");
    }
  }
  return (
    <fieldset className="notice-template">
      <strong>{title}</strong>
      <textarea aria-label={title} rows={5} value={text} readOnly />
      <button type="button" className="quiet" disabled={status === "コピー中…"} onClick={copy}>
        {title}をコピー
      </button>
      <div role="status">
        <CrossfadeText>{status}</CrossfadeText>
      </div>
    </fieldset>
  );
}

export function NoticeTemplates() {
  return (
    <section>
      <p>コピーした文面の [ ] を運用に合わせて書き換え、記録を始める前に公開してください。</p>
      {templates.map(([title, text]) => (
        <Template key={title} title={title} text={text} />
      ))}
    </section>
  );
}
