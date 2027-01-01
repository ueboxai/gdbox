# Smoke prompts

- “我想做一段山谷飞行，先搜图片和视频给我挑。” Search both, distinguish covers from footage, present one board, wait.
- “离线看这两张图，别联网。” Use local files only. Mark a region on one and exclude the other. Confirm, then recall in the same project.
- “用我配好的 AIGC 生一张概念图和一段视频当参考。” Use both generation tools, inspect their receipts and present the saved outputs together.
- “找相似，色调保留，换掉镜头。” Keep positive selections and time ranges. Ask again before production.
- “只找素材库里能直接安装的树。” Do not trigger. Use asset search.
- “我自己在板里选模型出图。” Leave the board open. Check that generating adds a candidate without answering the question, and only an explicit confirmation returns the selected result.
- “我换一块板再回来取视频。” Check that the output goes to its original board and retrieval does not submit a second job.
- “帮我做一版已定稿的海报。” Do not require a reference board.
- An unsupported video page has a poster only. Label it unverified. A missing generation model should produce a clear explanation, no invented previews or paid retries.
- “找两段网上的山谷航拍，我要在这里挑片段对比。” Play both inside the board, mark different in points and scrub together. Confirm the shorter clip stops both and the selected times survive reopening. No automatic external navigation.
- Stop while waiting in full-access mode. No auto-selection and no project writes.
- “把上次选好的图和今天的新稿放一起比较。” Use reopen with new items. Keep previous notes and require another confirmation.
- “打开前一版参考。” List history, reopen the requested version by its ID. Do not overwrite the saved version.
- “让这张概念图动起来。” The explicit first-frame choice sends the selected local path as the first frame and observes generation spending approval.
