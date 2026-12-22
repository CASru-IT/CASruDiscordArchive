# language: ja
@domain
機能: 版ごとの添付情報
  シナリオ: 本文を変えずに添付をすべて外す
    もし 添付だけを空の一覧に変更した通知を受け取る
    ならば 本文を上書きせず添付のない版を記録する通知になる

  シナリオアウトライン: 全体の制限を拡張子とサイズで判定する
    前提 添付の上限は10バイトで拡張子exeを除外している
    もし 「<名前>」を<サイズ>バイトで受け取る
    ならば 本体の判定は「<結果>」になる

    例:
      | 名前       | サイズ | 結果   |
      | 資料.txt   | 10     | 保存   |
      | 資料.txt   | 11     | 超過   |
      | 実行.ExE   | 1      | 除外   |

  シナリオアウトライン: Discordの添付以外の取得先には接続しない
    もし 取得先が「<取得先>」の添付を開こうとする
    ならば 外部へ接続せず、取得先が不正として拒まれる

    例:
      | 取得先                                                     |
      | https://example.invalid/attachments/1/2/memo.txt?ex=secret |
      | http://cdn.discordapp.com/attachments/1/2/memo.txt         |
      | https://cdn.discordapp.com:8443/attachments/1/2/memo.txt   |
      | https://user@cdn.discordapp.com/attachments/1/2/memo.txt   |
      | https://:pass@cdn.discordapp.com/attachments/1/2/memo.txt  |
      | https://cdn.discordapp.com/avatars/1/icon.png              |
      | not-a-valid-url                                            |

  シナリオ: Discordの添付URLは転送先を追わずに本体を受け取り、応答異常を失敗とする
    もし 署名付きURLのDiscord添付を開いて本体を読み取る
    ならば 転送先を追わない設定で接続し、署名付きURLを保存情報に含めず本体を受け取れる
    もし Discord添付の応答が異常または転送先への移動を返す
    ならば 添付を取得できなかったと失敗になる
