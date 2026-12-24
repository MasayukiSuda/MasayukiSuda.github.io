# 広告ブロックのルール / Content blocker rules

iOS アプリ「広告ブロック」が使う、Safari のコンテンツブロッカー用のルールと、その変換スクリプト。
Rules for a Safari content blocker app, converted from EasyList and EasyPrivacy.

## ライセンス / License

`rules/ads.json` と `rules/trackers.json` は、次のフィルタを Safari の形式に変換した改変物で、
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) で公開する。

`rules/ads.json` and `rules/trackers.json` are adaptations of the lists below, converted to Safari's
format and combined with a few rules for Japanese ad networks. They are licensed under
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).

- [EasyList](https://easylist.to/) and [EasyPrivacy](https://easylist.to/), by The EasyList authors
  ([licence](https://easylist.to/pages/licence.html))

The EasyList authors do not endorse this app or these files.

## 使い方

Node.js 22 以上。外部ライブラリは使わない。

```sh
cd adblocker/tools
node --test                      # 変換のテスト
node build.mjs                   # 取得して rules/ に書き出す
swift validate.swift ../rules    # WebKit でコンパイルできるか確かめる (macOS だけ)
```

毎週月曜に GitHub Actions (`.github/workflows/adblocker-rules.yml`) が同じことを行い、変わっていれば公開する。

日本の広告配信で足りないものは `tools/japan.txt` に足す。
