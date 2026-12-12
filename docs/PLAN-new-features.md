# Kế hoạch: lệnh Git bằng ngôn ngữ tự nhiên

Tài liệu này dành cho người (hoặc AI model) thực thi không có ngữ cảnh trước đó. Đọc hết mục 1, 2 và 3 trước khi sửa code. Mỗi mục bên dưới là một phần việc độc lập, làm được trong một phiên riêng, trên một nhánh riêng, thành một PR riêng.

## 1. Bối cảnh

Karen là Git client desktop local-first: Tauri 2 (backend Rust trong `src-tauri/`, gọi `git` CLI của hệ thống) và giao diện React + zustand (`src/renderer/`). Thiết kế và quy ước nằm ở `docs/ARCHITECTURE.md`, hướng dẫn đóng góp ở `CONTRIBUTING.md` (mục "Code conventions"), việc còn mở ở `docs/TODO.md`.

Kế hoạch được viết ngày 2026-12-11 (bản 1.1.2) sau một buổi brainstorm với chủ dự án. Mục E1 (trình sửa file, CodeMirror 6) đã xong cùng ngày trên nhánh `feat/explorer-editor-spike` và được gỡ khỏi tài liệu này; editor cũng được dùng cho ô kết quả của màn hình giải conflict và hộp sửa hunk. Mục V1 (left panel ảo hóa) và T1 (biểu tượng trên menu bar macOS, `src-tauri/src/tray.rs`) cũng đã xong và được gỡ khỏi đây. Các số dòng ghi dưới đây lấy từ một lần khảo sát code cùng ngày và chỉ gần đúng: tìm theo tên hàm nếu code đã dịch chuyển.

Những điều phải biết về kiến trúc trước khi làm bất kỳ mục nào:

- **Không thêm Tauri command mới.** Mọi lời gọi từ renderer đi qua bốn dispatcher có sẵn trong `src-tauri/src/lib.rs`: `git_call` (→ `GitService::call` trong `src-tauri/src/git/service.rs`, một `match method`), `app_call` (khoảng dòng 84–184), `ai_call`/`ai_stream`, `integrations_call`.
- **Thêm một method git** gồm bốn chỗ: hàm trong `src-tauri/src/git/`, khai báo trong `GitApi` (`src/shared/types.ts`, khoảng dòng 717–830), tên trong `GIT_METHODS` (`src/shared/gitMethods.ts`), một nhánh trong `GitService::call`. `window.git.<method>` được sinh tự động từ `GIT_METHODS` (`platform/bridge.ts`). Method `app_call` thì thêm tay vào `bridge.ts` và `AppApi` (`types.ts`, khoảng dòng 977). `src/renderer/src/platform/ipcContract.test.ts` báo lỗi khi hai phía lệch nhau.
- **Tham số:** mọi chuỗi từ IPC trở thành tham số git phải qua các hàm kiểm tra trong `src-tauri/src/git/args.rs` (`rev_arg`, `branch_name`, `path_arg`, …). Đường dẫn đặt sau `--`.
- **Khóa:** method nào thay đổi index, working tree hay ref local thì lấy `let _g = self.lock(repo).await;`. Lệnh mạng dùng `net_lock`/`remote_opts` (có cancel token và askpass).
- **Hành động của người dùng** đi qua `src/renderer/src/actions/` và `keybindings.ts` (`dispatch(command)`, id trong `src/shared/commands.ts`), để menu, command palette và phím tắt dùng chung một cài đặt.
- **Chạy một thao tác git từ renderer:** `useStore.getState().run(label, fn, opts)` (`state/store.ts`) lo trạng thái bận, toast lỗi và refresh.
- **Undo:** `offerUndo(repo, label, undoFn, opts)` trong `actions/undo.ts`. Journal (`state/journal.ts`) giữ **một** mục mỗi repo, trong 10 giây. Các mẫu có sẵn: `discardFiles` (`backupFiles` → thao tác → `restoreFiles`), `runRestorable` (`resolveRef` trước và sau → `restoreBranch`), `resetTo` trong `actions/refActions.ts` (`snapshot`/`applySnapshot`).
- **Xem trước thiệt hại:** `actions/impact.ts` trả về `ImpactLine[]`, hiển thị qua `prompt({ impact })` / `confirm(…, { impact })` trong `ui/dialogs.tsx`.
- **Preference mới:** thêm trường vào `interface Preferences` và giá trị mặc định vào `DEFAULT_PREFERENCES` (`types.ts`, khoảng dòng 438 và 562; thiếu mặc định thì bridge lọc mất key), rồi `check('key', 'nhãn')` trong `components/PreferencesModal.tsx`. Rust đọc bằng `store().preference_bool("key")` và không biết giá trị mặc định (gặp `None` thì tự hiểu là mặc định).
- **Bảo mật, không được làm yếu đi:** CSP chặt trong `tauri.conf.json`, capability tối thiểu (`src-tauri/capabilities/default.json`, không thêm plugin `fs`), giao diện không dùng `innerHTML`, token và AI key không sang webview.
- **Thư viện:** `package.json` không có thư viện editor hay virtualisation nào. Graph (`graph/Graph.tsx`) và cây file (`components/FileExplorer.tsx`) đều tự ảo hóa.

## 2. Quy tắc chung cho người thực thi

- **Phạm vi sản phẩm:** không thêm tài khoản, cloud, tính năng nhóm, license hay telemetry. Không nhắc tên, tài sản hay chuỗi của Git client thương mại khác trong code, tài liệu và commit message.
- **Kiểm tra sau mỗi mục:** `npm run typecheck`, `npm run lint`, `npm run test:web`, `npm run test:rust`, `cargo fmt --check` và `cargo clippy --all-targets -- -D warnings` (hai lệnh cargo chạy trong `src-tauri/`) đều phải qua. Số test không được giảm so với lúc bắt đầu mục.
- **Test:** logic thuần (parser, flatten, xử lý xuống dòng, …) có test vitest. Method git mới có test tích hợp trên repo tạm thật (`src-tauri/src/git/service_tests.rs`, `service_arg_tests.rs`).
- **Commit:** theo Conventional Commits như lịch sử repo (`feat(scope): …`, `fix(scope): …`). Mỗi mục một nhánh và một PR. Không tăng version, không gắn tag, không push nếu chủ dự án chưa yêu cầu.
- **Chạy app để kiểm tra:** chủ dự án dùng bản Karen đã cài hằng ngày. Khi chạy bản dev, đặt `KAREN_USER_DATA=/đường/dẫn/tạm` để dùng profile riêng và không tương tác với cửa sổ của bản đã cài. Lưu ý single-instance tắt trong bản dev, trừ khi đặt `KC_SINGLE_INSTANCE`.
- **Khi xong một mục:** xóa mục đó khỏi tài liệu này (bảng ở mục 3 và phần chi tiết), thêm các bước cần bấm thử vào "Needs manual testing in the app" trong `docs/TODO.md`, gỡ mục tương ứng khỏi "Not built yet", cập nhật `README.md` (Highlights, All features, bảng Network access nếu có kết nối mới), `CONTRIBUTING.md` và `docs/ARCHITECTURE.md` nếu hành vi hay phạm vi thay đổi.

## 3. Việc cần làm

Cỡ: S = dưới nửa ngày, M = một đến hai ngày, L = nhiều ngày. Cột "Chủ dự án" ghi quyết định cần chốt trước khi bắt đầu. Nếu chủ dự án chưa chốt, làm theo phương án mặc định ghi trong từng mục.

| Mục | Cỡ | Chủ dự án cần chốt |
|---|---|---|
| N1. Lệnh Git bằng ngôn ngữ tự nhiên trong command palette | L | Những thao tác AI được phép đề xuất (mặc định: chỉ thao tác local, không push) |

Làm theo thứ tự trong bảng: từ ít rủi ro đến nhiều rủi ro, và mục sau dùng lại được kinh nghiệm của mục trước. Các mục độc lập về logic nhưng cùng sửa vài file dùng chung (`types.ts`, `gitMethods.ts`, `service.rs`, `keybindings.ts`, `PreferencesModal.tsx`, `README.md`). Có thể làm song song trong các worktree riêng, nhưng merge lần lượt và rebase nhánh sau lên `main` mới nhất trước khi merge.

---

## N1. Lệnh Git bằng ngôn ngữ tự nhiên trong command palette

**Mục tiêu.** Người dùng gõ một yêu cầu, ví dụ "bỏ 3 commit cuối nhưng giữ thay đổi", "đổi tên nhánh này thành feature/login", hay "chuyển 2 commit cuối sang nhánh mới". AI đề xuất **một kế hoạch gồm các bước có kiểu**. Karen hiển thị kế hoạch, lệnh git tương đương và những gì sẽ mất, rồi chạy kế hoạch khi người dùng đồng ý. Chạy xong có **một Undo cho cả kế hoạch**.

**Nguyên tắc an toàn, không được nới:**
- AI **không bao giờ** sinh lệnh git thô để chạy. Không có IPC nào chạy tham số git tùy ý, và không được thêm IPC như vậy. Mỗi bước trong kế hoạch phải ánh xạ vào một method có sẵn của `GitApi`, đi qua kiểm tra tham số như mọi thao tác khác.
- **Phương án mặc định:** chỉ thao tác local. Không push, pull, fetch, không xóa nhánh trên remote, không force gì cả. Nếu yêu cầu cần thao tác mạng, kế hoạch dừng ở bước local và gợi ý người dùng tự làm bước còn lại.
- Luôn hiện màn xem trước. Không có chế độ "chạy luôn không hỏi".

**Hiện trạng.**
- Command palette: `components/FuzzyFinder.tsx`.
  - `COMMAND_LABELS` (20–65) và `commandItems` (67–85) dựng danh sách lệnh; tìm kiếm qua `fuzzyFilter` (`util/fuzzy.ts`).
  - Đã có mẫu mục dựng từ chữ người dùng gõ: `createBranchItem` (138–148) và `historyItems` (95–112).
- AI: `src-tauri/src/ai.rs` chỉ nhận text và trả text, không có tool use hay JSON schema. Renderer gọi `window.ai.complete(prompt, maxTokens, model, effort)` (`AiApi` trong `types.ts` 1082–1100).
- **Mẫu gần nhất để chép là tách commit:**
  - `smart/split.ts`: `buildSplitPrompt` dặn "Reply with JSON only…"; `extractJson` (chưa export) chịu được phần mở đầu, code fence và khối suy nghĩ; `parseSplitPlan` kiểm tra kết quả.
  - `smart/workflow.ts`: `proposeSplit` (273) và `commitSplit` (292) với `StepUpdate`/`StepState` (173–181).
  - `components/SmartCommitModal.tsx` hiển thị các bước và gọi `offerUndo` (470).
- Các method có kiểu sẵn dùng được:
  - Thao tác: `reset(repo, sha, mode)`, `revert`, `checkout`, `createBranch(repo, name, start?, checkout?)`, `deleteBranch`, `renameBranch`, `moveBranch(repo, name, sha, from)`, `stashSave`/`stashApply`/`stashPop`/`stashDrop`, `cherryPick(repo, shas[])`, `rebase(repo, onto)`, `merge(repo, ref, opts)`, `createTag`/`deleteTag`, `commit(repo, message, { amend })`.
  - Phục hồi: `resolveRef`, `countCommits`, `branchImpact`, `discardImpact`, `snapshot`/`applySnapshot`, `restoreBranch`.
- Mỗi method lấy khóa riêng, nên một kế hoạch nhiều bước không nguyên tử. Undo phải tự gom lại.

**Các bước.**

1. **Kiểu kế hoạch** (`smart/gitPlan.ts`, hàm thuần, có test):
   - `GitPlanStep` là union có `op`: `reset`, `revert`, `checkout`, `createBranch`, `deleteBranch` (chỉ nhánh local, không force trừ khi nhánh đã merge), `renameBranch`, `moveBranch`, `stashSave`, `stashApply`, `stashPop`, `stashDrop`, `cherryPick`, `rebase` (không tương tác), `merge`, `createTag`, `deleteTag`, `amendMessage`.
   - Không có interactive rebase trong bản đầu.
   - Mỗi bước có `why`: một câu giải thích ngắn.
   - Câu trả lời của AI là một trong ba dạng:
     - `{ kind: 'plan', summary, steps }`
     - `{ kind: 'clarify', question }`: yêu cầu mơ hồ, AI hỏi lại
     - `{ kind: 'unsupported', reason, suggestion? }`: yêu cầu cần thao tác mạng hoặc ngoài danh sách
2. **Ngữ cảnh gửi cho AI** (`buildGitPlanPrompt`):
   - Nhánh hiện tại và HEAD.
   - Trạng thái working tree: số file staged, unstaged và untracked (không gửi nội dung).
   - Thao tác đang dở (merge, rebase, …).
   - Tối đa 200 nhánh local kèm upstream và ahead/behind.
   - 30 commit gần nhất trên HEAD (SHA ngắn, tóm tắt, tác giả, có phải merge không).
   - Danh sách stash và nhánh mặc định.
   - **Không gửi diff hay nội dung file.**
   - Prompt liệt kê đúng các `op` được phép và kiểu tham số. Thêm hướng dẫn: tham chiếu commit bằng SHA có trong ngữ cảnh, không bịa SHA; chọn phương án ít phá hủy nhất (ví dụ `reset --soft`/`mixed` trước `hard`, `revert` cho commit đã push).
   - Ô ghi chú của người dùng dùng `withUserNotes` như `smart/assist.ts`.
3. **Kiểm tra kế hoạch:**
   - Export `extractJson` từ `smart/split.ts`, hoặc chuyển nó sang `smart/json.ts`.
   - `parseGitPlan(raw, context)` kiểm tra từng bước: `op` thuộc danh sách; `mode` hợp lệ; nhánh và tag tồn tại khi bước cần chúng tồn tại; tên mới hợp lệ theo `validateRefName` (`ui/dialogs.tsx`); SHA phải resolve được.
   - Bước không hợp lệ thì báo lỗi rõ ràng và cho người dùng sửa yêu cầu. Không bao giờ chạy một phần kế hoạch không hợp lệ.
   - Mô phỏng tuần tự trên một bản sao trạng thái ref, để bước sau thấy được nhánh mà bước trước tạo ra.
4. **Lối vào:**
   - Thêm lệnh `COMMANDS.askGit` ("Ask Git…") vào `commands.ts`, `dispatch`, `COMMAND_LABELS` và menu Repository (`src-tauri/src/menu.rs`).
   - Phím tắt gợi ý: `mod+shift+k`; kiểm tra chưa bị dùng trong `KEYBINDINGS`.
   - Trong palette ở chế độ `'commands'`: khi chuỗi gõ có từ 3 từ trở lên, hoặc không còn kết quả fuzzy nào, thêm mục "Ask AI: <chuỗi gõ>" ở cuối danh sách (ở đầu nếu không có kết quả). Chọn mục này thì mở `AskGitModal` với chuỗi đã điền sẵn.
   - Chưa cấu hình AI thì hiện `AiQuickSetup` như smart commit.
5. **`AskGitModal`** (`components/AskGitModal.tsx`):
   - Ô nhập yêu cầu, chọn model và effort (`components/AiTaskOptions.tsx`, `smart/aiTask.ts`), nút "Plan". Trong lúc chờ có trạng thái đang chạy và nút dừng (`ai_call('cancel')` nếu dùng stream).
   - Xem trước kế hoạch:
     - Tóm tắt.
     - Từng bước có câu mô tả bằng lời của Karen (sinh từ `op`, không dùng câu của AI làm nhãn chính), lý do (`why`, chữ nhỏ) và lệnh git tương đương chỉ để đọc (ví dụ `git reset --soft abc1234`).
     - Khối "What changes" gộp các `ImpactLine` của `actions/impact.ts`: `resetImpact`, `deleteBranchImpact`, `moveBranchImpact`, `discardImpact`.
     - Bước phá hủy (reset hard, xóa nhánh chưa merge, drop stash) đánh dấu `danger`, và nút chạy đổi thành "Run (destructive)".
   - Với `clarify`: hiện câu hỏi, người dùng trả lời trong cùng ô và gửi lại kèm lịch sử ngắn. Với `unsupported`: hiện lý do và gợi ý.
   - Nút "Copy commands" chép chuỗi lệnh git tương đương để người dùng tự chạy trong terminal nếu muốn.
6. **Chạy và Undo:**
   - Trước khi chạy:
     - `resolveRef` HEAD và mọi nhánh mà kế hoạch sẽ đụng tới.
     - Ghi lại danh sách stash.
     - `snapshot()` working tree nếu có bước đụng tới nó (reset mixed/hard, checkout, stash, merge, rebase, cherry-pick, revert).
   - Chạy từng bước qua `store.run`, cập nhật trạng thái mỗi bước như `commitSplit`. Lỗi ở bước nào thì dừng ngay và hiện lỗi.
   - Dù xong hết hay dừng giữa chừng, gọi một `offerUndo` duy nhất ("Undo Ask Git"):
     - Hủy thao tác đang dở nếu có (`abortOperation`).
     - `restoreBranch` từng nhánh về SHA cũ; tạo lại nhánh đã xóa; xóa nhánh mới tạo; checkout lại nhánh ban đầu.
     - `applySnapshot` nếu đã chụp.
   - Viết phần dựng hàm undo thành hàm thuần nhận "trạng thái trước" và "các bước đã chạy", có test.
   - Undo stash mất tác dụng sau `stashDrop`. Bước `stashDrop` vì vậy luôn được đánh dấu `danger` và nói rõ là không hoàn tác được, trừ khi dùng `stashStore` (`recovery.rs:127`) để khôi phục từ SHA đã ghi.
7. **Tài liệu:**
   - README: mục AI; bảng Network access, hàng AI thêm "branch names and recent commit subjects for Ask Git".
   - ARCHITECTURE: một dòng Design choices giải thích vì sao AI chỉ đề xuất các bước có kiểu chứ không sinh lệnh thô.

**Bấm thử:** "undo my last commit but keep the changes"; "move the last 2 commits to a new branch called x" (createBranch, rồi reset trên nhánh hiện tại); "rename this branch to …"; "squash the last 3 commits" (reset soft rồi commit, hoặc unsupported nếu không có commit message); một yêu cầu cần push (phải trả unsupported); một yêu cầu mơ hồ (clarify); Undo sau một kế hoạch nhiều bước; một bước lỗi giữa chừng (ví dụ cherry-pick bị conflict) rồi Undo.
