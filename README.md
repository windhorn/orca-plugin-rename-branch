# Rename Branch

GitHub の Issue からワークスペースを作ると、Claude Sonnet が Issue を読み、ブランチ名を `種類/Issue番号-内容` の形に変更する Orca プラグインです。

| Issue | ブランチ名の例 |
| --- | --- |
| #100 ログインすると 500 エラーになる | `fix/100-login-500-error` |
| #101 ダークモードに対応する | `feat/101-dark-mode-support` |
| #102 初期セットアップ | `chore/102-initial-project-setup` |

- 種類は、Issue のタイトル、本文、ラベルから `feat` `fix` `refactor` `perf` `docs` `test` `build` `ci` `chore` のどれかに決まります。
- ワークスペースができると自動で動き、10 秒ほどで変わります。
- 同じ名前のブランチがすでにあるときは、`-2`、`-3` と番号を付けます。
- 変更できなかったときは、元の名前のまま、理由を通知で知らせます。

## 変更しないブランチ

変更するのは、Orca が Issue から自動で付けた名前だけです。次のブランチはそのまま残します。

- 作るときに自分で指定したブランチや、既存のブランチ
- 自分で名前を入力したワークスペースのブランチ（`orca worktree create` で作ったものは、必ず名前を指定するので、すべて含みます）
- Sonnet が読んでいる間に、名前を変えた、別のブランチに切り替えた、または push したブランチ
- アーカイブから戻したワークスペースや、プラグインを入れる前からあるワークスペースのブランチ

## 必要なもの

- macOS
- Orca 1.4.324 以降
- [GitHub CLI](https://cli.github.com/)（`gh auth login` でログイン済みであること）
- [Claude Code](https://code.claude.com/docs) 2.1.169 以降（ログイン済みであること。動作は 2.1.352 で確認しています）

`GH_TOKEN` や `ANTHROPIC_API_KEY` などの環境変数による認証は使えません。Orca がプラグインに渡さないためです。

## インストール

```sh
orca plugin install <このフォルダのパス>
```

最初の実行では、プラグインに許可する内容と、承認して入れるためのコマンドが表示されます。

## 制限

- 対象は GitHub の Issue だけです。PR や、Linear、Jira、GitLab の課題から作ったワークスペースのブランチは変更しません。
- SSH 接続先など別のマシンにあるワークスペースと、複数のリポジトリをまとめたワークスペースには対応していません。
- ワークスペースと同時に動き出すエージェントやセットアップスクリプトには、変更が終わるまで元のブランチ名が見えます。
- Issue のタイトル、本文、ラベルは、手元の Claude Code を通して Claude に送られ、その利用枠を使います。

## 開発

```sh
orca plugin test .                       # テスト（GitHub と Claude には接続しません）
orca plugin dev watch .                  # このフォルダを Orca に読み込み、ログを表示する。Ctrl-C で外れる
orca plugin logs local.rename-branch     # 変更した名前と、失敗した理由
```
