# Kế hoạch: lệnh Git bằng ngôn ngữ tự nhiên, shallow/sparse clone, left panel ảo hóa, menu bar

Tài liệu này dành cho người (hoặc AI model) thực thi không có ngữ cảnh trước đó. Đọc hết mục 1, 2 và 3 trước khi sửa code. Mỗi mục từ T1 trở đi là một phần việc độc lập, làm được trong một phiên riêng, trên một nhánh riêng, thành một PR riêng.

## 1. Bối cảnh

Karen là Git client desktop local-first: Tauri 2 (backend Rust trong `src-tauri/`, gọi `git` CLI của hệ thống) và giao diện React + zustand (`src/renderer/`). Thiết kế và quy ước nằm ở `docs/ARCHITECTURE.md`, hướng dẫn đóng góp ở `CONTRIBUTING.md` (mục "Code conventions"), việc còn mở ở `docs/TODO.md`.

Kế hoạch được viết ngày 2026-12-11 (bản 1.1.2) sau một buổi brainstorm với chủ dự án. Mục E1 (trình sửa file, CodeMirror 6) đã xong cùng ngày trên nhánh `feat/explorer-editor-spike` và được gỡ khỏi tài liệu này; editor cũng được dùng cho ô kết quả của màn hình giải conflict và hộp sửa hunk. Các số dòng ghi dưới đây lấy từ một lần khảo sát code cùng ngày và chỉ gần đúng: tìm theo tên hàm nếu code đã dịch chuyển.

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
| T1. Biểu tượng trên menu bar macOS | M | Chỉ macOS (mặc định) hay cả Windows/Linux; bật mặc định hay không |
| V1. Left panel ảo hóa | M | |
| S1. Shallow clone, sparse checkout, tải thêm lịch sử | L | |
| N1. Lệnh Git bằng ngôn ngữ tự nhiên trong command palette | L | Những thao tác AI được phép đề xuất (mặc định: chỉ thao tác local, không push) |

Làm theo thứ tự trong bảng: từ ít rủi ro đến nhiều rủi ro, và mục sau dùng lại được kinh nghiệm của mục trước. Các mục độc lập về logic nhưng cùng sửa vài file dùng chung (`types.ts`, `gitMethods.ts`, `service.rs`, `keybindings.ts`, `PreferencesModal.tsx`, `README.md`). Có thể làm song song trong các worktree riêng, nhưng merge lần lượt và rebase nhánh sau lên `main` mới nhất trước khi merge.

---

## T1. Biểu tượng trên menu bar macOS

**Mục tiêu.** Xem trạng thái coding agent (đang làm, đang chờ bạn) của mọi repo mà không cần mở cửa sổ Karen. Bấm vào một agent thì nhảy tới đúng tab repo và terminal của agent đó.

**Hiện trạng.**
- **Cargo:** `src-tauri/Cargo.toml` dòng 17 là `tauri = { version = "2", features = [] }`, chưa bật `tray-icon`. Capability không cần đổi vì tray được dựng trong Rust.
- **Trạng thái agent chỉ có ở renderer:**
  - Logic đoán trạng thái: `agents/activity.ts`, kiểu `Activity = 'idle' | 'working' | 'attention'`.
  - Nơi lưu: `state/terminals.ts`, store `useTerminals` với `sessions: TermMeta[]` (`key`, `repo`, `agent`, `label`, `activity`, `exited`).
  - Cách gộp trạng thái theo repo (attention thắng working) đang viết thẳng trong `components/TabsBar.tsx:19–22`, chưa tách thành helper.
  - Rust không biết gì về trạng thái agent.
- **Nhảy tới một agent:** `showSession(meta)` trong `actions/agentActions.ts:56–61`.
- **Đưa cửa sổ lên trước:** chỉ làm được từ Rust. Mẫu có sẵn là `launch::deliver` (`src-tauri/src/launch.rs:73–89`): unminimize, show, set_focus, rồi emit.
- **Repo gần đây:** Rust đọc được từ `backend.store` (`app_state.rs`, `recent: Vec<RecentRepo>`), cập nhật trong `add_recent` (114–131).
- **Khi đóng cửa sổ cuối trên macOS:** app vẫn chạy (`prevent_exit`, `lib.rs` 467–483) nhưng mọi pty bị kill (`WindowEvent::Destroyed` → `kill_owner`). Lúc đó không còn agent nào.
- **Icon:** chưa có icon template đơn sắc. `src-tauri/icons/icon.svg` có glyph nhánh git (dòng 14–25) để tách ra.

**Phương án mặc định:** chỉ macOS (`#[cfg(target_os = "macos")]`), bật mặc định, tắt được trong Preferences. Windows và Linux làm sau, vì Linux cần `libayatana-appindicator` khi đóng gói.

1. **Cargo:** `features = ["tray-icon", "image-png"]`.
2. **Icon template:**
   - Tạo `src-tauri/icons/tray/` với PNG đen trên nền trong suốt, kích thước 18×18 và 36×36 (@2x).
   - Ba biến thể: thường; working (glyph và một chấm rỗng); attention (glyph và một chấm đặc).
   - Dựng tray với `icon_as_template(true)` để macOS tự đổi màu theo menu bar.
   - Nếu máy không có công cụ chuyển SVG sang PNG (`rsvg-convert`, `qlmanage -t`), ghi vào TODO cho chủ dự án và tạm dùng `icon.png` thu nhỏ.
3. **Đẩy trạng thái từ renderer xuống Rust:**
   - Tách helper `agentSummary(sessions)` trong `state/terminals.ts` (hoặc `agents/summary.ts`). Helper trả về danh sách `{ key, repo, repoName, agent, label, activity }` của các phiên agent chưa thoát. Có test vitest. `TabsBar` chuyển sang dùng helper này.
   - `useTerminals.subscribe` → debounce khoảng 300 ms → `window.app.setAgentStatus(list)`, một method `app_call` mới (thêm vào `bridge.ts` và `AppApi`). Chỉ gửi khi danh sách thực sự đổi.
4. **Rust (`src-tauri/src/tray.rs`):**
   - `Backend` giữ `Mutex<HashMap<window_label, Vec<AgentStatus>>>`. `setAgentStatus` ghi theo label của cửa sổ gọi. `WindowEvent::Destroyed` xóa mục của cửa sổ đó.
   - Mỗi lần trạng thái đổi:
     - Chọn icon: có agent attention thì biến thể attention, không thì có working thì biến thể working, còn lại là icon thường.
     - `set_title` hiện số agent đang chờ, để trống khi bằng 0.
     - `set_tooltip`, ví dụ "2 agents working, 1 waiting".
     - Dựng lại menu.
   - Menu tray, theo thứ tự:
     - Mỗi agent một mục: "Claude Code — <repo> (<label>) — Waiting for you". Nhóm "waiting" lên đầu.
     - Không có agent thì một mục tắt: "No coding agents running".
     - Đường kẻ phân cách.
     - "Open Karen".
     - "Recent repositories ▸": yêu thích trước, tối đa 10 mục.
     - Đường kẻ phân cách.
     - "Preferences…", "Quit Karen".
   - Bấm một agent:
     1. Show và focus cửa sổ có label đó.
     2. Emit `evt:showAgent` (thêm vào hằng số Rust và vào `IPC` trong `types.ts`) với `key` tới cửa sổ.
     3. Renderer gọi `showSession`.
   - Bấm repo gần đây: `launch::deliver` với `source: "tray"`. Kiểm tra `actions/openActions.ts` không hỏi xác nhận với nguồn này.
   - "Open Karen": giống `RunEvent::Reopen` (tạo cửa sổ nếu chưa có).
   - "Preferences…": dùng lại id lệnh của menu app qua `menu::handle_event`. Lưu ý hàm này return sớm khi không có cửa sổ, nên tạo cửa sổ trước.
   - Dựng lại submenu repo gần đây sau `addRecent`, `toggleFavorite`, `removeRecent` trong `app_call`.
   - Xử lý sự kiện tray bằng `TrayIconBuilder::on_menu_event`, đừng trộn vào `menu::handle_event` chung.
5. **Preference `showMenuBarIcon`** (mặc định `true`) trong mục "External tools", cạnh `agentNotifications`. Chỉ hiện trên macOS. Áp dụng ngay khi đổi: trong nhánh `setPreferences` của `app_call` (`lib.rs` khoảng 93), xem patch có key này thì tạo hoặc gỡ tray.
6. **Tùy chọn, nếu còn thời gian:** đặt số agent đang chờ làm badge trên Dock (`set_badge_count`). Thêm preference riêng hoặc dùng chung preference ở bước 5.
7. **Tài liệu:** README (mục Interface và Highlights); ARCHITECTURE (một dòng Design choices: trạng thái agent vẫn tính ở renderer, Rust chỉ hiển thị).

**Ngoài phạm vi:** giữ agent chạy sau khi đóng cửa sổ cuối. Pty gắn với cửa sổ, đổi điều này là một thay đổi kiến trúc riêng. Ghi vào TODO như một ý cho sau.

**Bấm thử:** agent working, rồi waiting, rồi bấm từ tray khi Karen ở nền, khi bị thu nhỏ và khi ở Space khác; hai repo mỗi repo một agent; tắt preference; menu bar sáng và tối; đóng cửa sổ cuối (tray còn và "Open Karen" chạy).

---

## V1. Left panel ảo hóa

**Mục tiêu.** Left panel cuộn mượt với repo có hàng nghìn nhánh hoặc tag. Hành vi hiện có giữ nguyên: lọc, thu gọn theo thư mục, context menu, solo/hide, hover card, điều khiển bằng bàn phím.

**Hiện trạng.**
- `src/renderer/src/components/LeftPanel.tsx` (khoảng 529 dòng) render DOM thường.
- Các section theo thứ tự: Local, Remote (mỗi remote một thư mục), Pull requests (`PullRequestList.tsx`), Actions (`ActionsList.tsx`), Tags, Stashes, Submodules, Worktrees.
- `renderTree` (126–141) đệ quy dựng cây. Cây được dựng từ `util/refTree.ts` (`buildRefTree`, `filterRefItems`, có test).
- Mỗi `RefRow` (376–440) có `useHoverCard()` riêng và chạy `hiddenRefs.includes`, `soloRefs.includes`, `worktreeForBranch` (một lần `find` tuyến tính).
- Trạng thái thu gọn nằm trong `prefs.collapsedGroups[repo.path][key]`.
- Bàn phím: `useRovingFocus` (`ui/roving.ts`) tìm hàng bằng `querySelectorAll` trên DOM. Cách này **hỏng khi ảo hóa**, vì hàng ngoài màn hình không được mount.
- Mẫu gần nhất để chép: cây file trong `FileExplorer.tsx`.
  - Làm phẳng cây bằng `util/fileTree.ts` thành các hàng có `depth` và `expanded`.
  - Render một cửa sổ hàng với overscan 10, và một spacer có `paddingTop`.
  - Phím mũi tên và cuộn tới hàng đều dựa trên chỉ số (index).

**Các bước.**

1. **Làm phẳng thành danh sách hàng** (`util/leftPanelRows.ts`, hàm thuần, có test):
   - Đầu vào là repo, prefs (collapsed, filter), dữ liệu PR và Actions.
   - Đầu ra là `Row[]`, mỗi hàng một trong các kiểu: section header, thư mục ref, ref, remote, stash, submodule, worktree, PR, Actions run, hàng "empty" hoặc "loading".
   - Mỗi hàng có `key` ổn định và `height`. Dùng chiều cao cố định theo kiểu hàng, lấy từ `--row-h` trong `styles/shell.css`. Nếu PR hoặc Actions có hàng cao khác thì hỗ trợ chiều cao thay đổi bằng mảng tổng tiền tố và tìm nhị phân, đừng ép mọi thứ cùng cao.
   - Section thu gọn thì chỉ có hàng header. Khi đang lọc thì mở hết, như hiện tại.
2. **PR và Actions:**
   - Hai section này đang là component tự lấy dữ liệu. Tách hook lấy dữ liệu (`usePullRequests`, `useActionRuns`) ra khỏi phần render, để `LeftPanel` có dữ liệu mà làm phẳng.
   - Phần render từng hàng giữ thành component nhỏ (`PullRequestRow`, `ActionRunRow`).
   - Kiểm tra polling của chúng không đổi tần suất.
3. **Render cửa sổ hàng** trong `.lp-scroll`:
   - Đo chiều cao bằng `ResizeObserver`. Tính `first`/`last` theo `scrollTop`, overscan khoảng 10.
   - Chỉ mount các hàng trong cửa sổ, đặt tuyệt đối hoặc dùng spacer như FileExplorer.
   - Header của section đang cuộn qua có thể dính trên đầu (sticky). Không bắt buộc; làm nếu dễ.
4. **Bàn phím theo chỉ số:**
   - Thay `useRovingFocus` trong panel này bằng một focus index lưu trong state.
   - Up/Down/Home/End/PageUp/PageDown đổi index, cuộn tới hàng, rồi focus hàng sau khi nó được mount.
   - Enter/Space: hành động như click. Right/Left: mở hoặc thu thư mục và section. Shift+F10 và phím Menu: context menu.
   - ArrowDown từ ô lọc vào hàng đầu tiên.
   - Giữ `role="tree"`, `aria-level`, `aria-expanded` và `aria-setsize`/`aria-posinset` để trình đọc màn hình vẫn biết vị trí.
   - Nếu `ui/roving.ts` còn được nơi khác dùng thì giữ nguyên nó.
5. **Bớt việc trên mỗi hàng:**
   - `hiddenRefs` và `soloRefs` thành `Set` (memo).
   - `worktreeForBranch` thành `Map` dựng một lần.
   - Hover card: một instance dùng chung cho cả panel, gắn theo hàng đang hover, thay vì mỗi hàng một hook. Hoặc giữ mỗi hàng một hook nếu đo thấy ổn, vì giờ chỉ còn vài chục hàng được mount.
6. **`revealRef`** (`LeftPanel.tsx` 38–70) và mọi chỗ cuộn tới một ref trong panel: chuyển sang cuộn theo index, mở thư mục cha nếu đang thu gọn.
7. **Đo đạc:**
   - Thêm script `scripts/make-many-branches.sh` (hoặc fixture trong test) tạo repo có 5.000 nhánh lồng thư mục, 2.000 tag và 50 remote branch.
   - Ghi kết quả vào PR: thời gian render lần đầu, khung hình khi cuộn, thời gian refresh. Đo trong app (WKWebView), không chỉ trong Chromium.
   - Nếu `for-each-ref` với `%(upstream:track)` (`service.rs` `refs`, khoảng 594–676) chậm rõ ở 5.000 nhánh, ghi vào TODO mục "Measurements still to take". Không sửa backend trong mục này.
8. **Tài liệu:** gỡ "Virtualised left panel…" khỏi TODO "Not built yet"; thêm dòng đo vào "Measurements" nếu còn việc.

**Bấm thử:** repo 5.000 nhánh (cuộn, lọc, thu gọn, mở); toàn bộ bằng bàn phím; context menu từng loại hàng; solo/hide; double-click checkout; click PR và Actions; VoiceOver đọc được vị trí trong cây.

---

## S1. Shallow clone, sparse checkout, tải thêm lịch sử

**Mục tiêu.** Clone nhanh các repo lớn (chỉ lịch sử gần đây, chỉ vài thư mục). Repo shallow hiển thị trung thực: graph biết lịch sử bị cắt, không nói "Beginning of history", và cho tải thêm.

**Hiện trạng.**
- Hộp thoại clone: `components/CloneInitModals.tsx` (`CloneForm`, 40–125). Chỉ có URL, thư mục cha và tên thư mục. Submit gọi `window.git.clone(url, dest)`.
- Backend: `GitService::clone_repo` (`service.rs` 545–574) chạy `clone --progress --recurse-submodules -- url dest`.
  - Tiến độ được gửi qua `evt:progress`.
  - Có thể dừng giữa chừng qua `cancelOperation(dest)`; khi dừng thì xóa thư mục làm dở.
- **Không chỗ nào xử lý shallow hay sparse.** Không có `--is-shallow-repository`, không đọc `.git/shallow`, không có `sparse-checkout`.
  - Commit ở ranh giới shallow (grafted) có `%P` rỗng, nên `parse.rs` cho `parents: []` và graph vẽ nó như commit gốc.
  - `state/logPaging.ts` `reachedEnd` coi log ngắn là hết lịch sử. Footer của `Graph.tsx` (476–489) vì thế ghi "Beginning of history".
  - Số ahead/behind có thể sai khi merge-base nằm ngoài ranh giới shallow.
- Fetch: `GitService::fetch` (`service.rs` 1333–1348) chạy `fetch --progress --tags [--prune] <remote>|--all`.

**Các bước.**

1. **Tùy chọn clone:**
   - `clone(url, dest, opts?)` nhận tham số thứ ba `CloneOptions` (khai báo trong `types.ts`):
     - `depth?: number`
     - `shallowSince?: string` (YYYY-MM-DD)
     - `singleBranch?: boolean`
     - `branch?: string`
     - `sparse?: string[]` (thư mục, cone mode)
     - `blobless?: boolean`
   - Kiểm tra trong `args.rs`:
     - `depth` là số nguyên từ 1 đến 1.000.000
     - ngày đúng định dạng
     - `branch` qua `branch_name`
     - từng thư mục sparse qua `path_arg`, không bắt đầu bằng `/` hay `-`, không chứa `..`
   - Ghép tham số: `--depth N`, `--shallow-since=DATE`, `--single-branch`, `--branch B`, `--filter=blob:none` (khi blobless, hoặc mặc định khi có sparse), `--sparse`. Khi có `depth`, thêm `--shallow-submodules`.
   - Có sparse: sau clone chạy `sparse-checkout set --cone -- <dirs>` dưới cùng cancel token, có dòng tiến độ riêng.
   - Test tích hợp với repo nguồn tạo tạm (clone qua đường dẫn `file://` để `--depth` có hiệu lực).
2. **Giao diện clone:**
   - `CloneForm` thêm khối "Advanced" thu gọn, gồm các trường:
     - "History": Full / Last N commits / Since date
     - "Only this branch", kèm ô nhập nhánh (để trống là nhánh mặc định)
     - "Only these folders" (mỗi dòng một thư mục)
     - "Download file contents on demand" (blobless)
   - Giải thích ngắn dưới mỗi tùy chọn. Nhớ lựa chọn gần nhất trong `localStorage`, không lưu vào preferences.
3. **Trạng thái repo:**
   - Thêm vào kết quả `status` (hoặc `RepoInfo`) các trường:
     - `shallow: boolean`, từ `rev-parse --is-shallow-repository`
     - `sparse: { enabled: boolean, cone: boolean, paths: string[] } | null`, từ `config core.sparseCheckout` và `sparse-checkout list`
   - Watcher (`git/watcher.rs`): thay đổi ở `.git/shallow` và `.git/info/sparse-checkout` tính là scope `refs`.
4. **Graph với repo shallow:**
   - Đọc danh sách SHA trong `.git/shallow`, hoặc lấy commit grafted bằng `log --format=%H%x00%P` rồi so với file đó. Đánh dấu `grafted: true` trên `Commit`.
   - `graph/layout.ts`: commit grafted vẽ như hàng có `truncated` (đường lane chạy ra mép, giống parent chưa tải), không phải gốc.
   - `logPaging`: hết log trong repo shallow thì footer ghi "History is shallow" kèm các nút **Fetch 100 more**, **Fetch 1,000 more**, **Fetch full history**.
   - `revealRef` (`LeftPanel.tsx`): toast "older than the N newest commits" thêm gợi ý tải thêm lịch sử khi repo shallow.
   - Chỗ hiển thị ahead/behind (`BehindBanner`, compare): khi shallow thì kèm chú thích "may be incomplete (shallow clone)".
5. **Tải thêm lịch sử:**
   - Method `fetchHistory(repo, remote | null, deepen: number | null)`: `fetch --progress --deepen=N`, hoặc `--unshallow` khi `deepen` là null.
   - Dùng `net_lock` và `remote_opts`, như `fetch`.
   - Thêm action trong `actions/refActions.ts` và lệnh trong command palette "Fetch more history…". Hiện trong menu Repository khi repo shallow.
6. **Sparse checkout trên repo có sẵn:**
   - Hộp thoại "Sparse checkout…" (menu Repository và command palette) có nút bật/tắt và danh sách thư mục.
   - Chọn thư mục bằng cây từ `ls-tree -d -r --name-only HEAD`. Đây là method mới, vì `listFiles` chỉ thấy file đang có trên đĩa.
   - Method `sparseCheckout(repo, action, paths)`: action là `set`, `add` hoặc `disable`, và luôn dùng cone mode. Lấy `self.lock(repo)`.
   - Trước khi áp dụng, cảnh báo nếu có thay đổi chưa commit trong các thư mục sắp bị gỡ, vì git sẽ từ chối.
   - Khi sparse đang bật, thanh trạng thái hoặc header file explorer hiện "Sparse checkout: N folders".
7. **Tài liệu:**
   - README: mục Repositories.
   - ARCHITECTURE: một dòng về cách nhận biết commit grafted.
   - TODO: gỡ "Sparse checkout and shallow clone options".

**Bấm thử:** clone `--depth 1` một repo lớn trên GitHub (tiến độ, dừng giữa chừng); cuộn tới cuối graph, rồi Fetch 100 more, rồi Fetch full history; clone sparse hai thư mục, rồi thêm một thư mục, rồi tắt sparse; auto-fetch trên repo shallow không làm mất trạng thái shallow; một repo có submodule.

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
