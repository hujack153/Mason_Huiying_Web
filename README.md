# 暉盈國際事業有限公司 官方網站

https://huiyingmaterials.com

防水材料、外牆多彩仿石塗料、環氧樹脂地坪的產品網站。後台位於 `/admin/`，統一管理首頁、公司資訊、圖片、各類產品、文章、詢價與發布紀錄。內容存成 `content/` 裡的 JSON；部署時由 `_build/` 的產生器輸出靜態 HTML 到 `dist/`。

## 結構

```
├── content/                 網站內容（後台編輯的就是這裡）
│   ├── company.json         公司資訊：電話、地址、Email、統編
│   ├── zh/ · en/
│   │   ├── waterproofing.json   防水材料系列
│   │   ├── stone.json           仿石塗層產品與色卡
│   │   ├── epoxy.json           環氧地坪：基礎層＋系統、FAQ
│   │   ├── articles/*.json      技術專欄（檔名＝網址代稱）
│   │   └── solutions/*.json     五個施作部位頁
├── _build/                  產生器（Python 3，只用標準函式庫）
│   ├── build_all3.py        主程式：python3 _build/build_all3.py
│   ├── content.py           讀取 content/，處理 **粗體**、代號、數量
│   ├── build_all*.py · layout2.py · figures.py
│   ├── robots_template.txt · llms_template.txt
├── admin/                   原有 Decap CMS 與設定，建置後保留在 /admin/classic.html
├── cms-auth/                Worker 登入、線上內容 API、GitHub 草稿與發布
├── assets/                  CSS、JS、字型、圖片（後台上傳的圖在 assets/img/uploads/）
├── static/                  原樣複製到 dist/ 的檔案：favicon、manifest、_headers
├── wrangler.jsonc           Cloudflare Workers 設定（公開目錄 dist/）
└── dist/                    建置輸出，不進 git
```

## 修改流程

1. 打開 https://huiyingmaterials.com/admin/ ，輸入原本的後台密碼。
2. 選「修改網站」「產品管理」或「客戶詢價」。「修改網站」內選首頁文字、圖片、文章或施作部位；「產品管理」內選防水、仿石或環氧。公司資訊與發布紀錄在「網站設定」。
3. 修改會自動存成草稿。先用對應的草稿預覽檢查，再按「檢查修改並發布」，勾選這次要更新的分類。本次發布與保留草稿會分開列出，待補英文的產品可稍後完成。
4. 後台將相關內容一次提交到 `main`，顯示建置進度。看到「網站已更新」後可開啟網站檢查。

版本衝突時可按「合併我的修改」，逐項選擇保留內容。備份可在後台匯入。「發布紀錄與還原」會先把舊版內容載入草稿，預覽後仍需確認發布。重設與發布重載期間會暫停編輯，保護尚未處理的輸入。「進階管理」保留原有 Decap 供維護使用。

狀態列會區分「修改尚未儲存」「草稿已儲存，尚未上線」「網站更新中」與「網站已更新」。產品在手機以卡片呈現，文章、仿石、環氧、施作部位、首頁與公司資料皆可用完整官網模板預覽。預覽停用導覽、腳本及表單送出，使用草稿中的文字、圖片與公司資訊。

## 三分鐘使用教學

後台上方的「使用教學」會在新視窗開啟 `/admin/demo/`，首次使用也會顯示可略過的教學提示。三步依序練習改首頁文字、修改與隱藏／恢復範例產品，以及選擇分類模擬發布。可以返回前一步、略過、重新開始或隨時回到後台。

教學使用獨立頁面與固定範例資料，只保存在該頁記憶體。它不載入正式工作台程式，不讀取正式草稿，也沒有儲存、發布、詢價或上傳的正式 API 介面。頁面的 CSP 禁止網路連線與表單送出。重新載入或關閉頁面即捨棄練習內容，正式後台原有的修改仍留在原視窗。教學頁與腳本經相同的後台登入保護。

## 上線設定

在 Cloudflare 的 Workers & Pages → `mason-huiying-web` → Settings → Variables and Secrets 設定三個執行時 Secret，再按 Deploy。Builds 內的變數僅供建置使用。

| Secret 名稱 | 用途 |
| --- | --- |
| `ADMIN_PASSWORD` | 公司後台登入密碼。 |
| `GITHUB_TOKEN` | 僅授權此 repo 的 Contents 讀寫憑證。 |
| `STUDIO_ENCRYPTION_KEY` | 至少 32 字元的獨立隨機金鑰，固定用於保護草稿與詢價。 |

獨立加密金鑰應妥善保存。日後更換登入密碼或 GitHub 憑證可維持新版資料可讀。舊版 v1 草稿仍需原本的密碼與憑證解密，應先登入、合併並重新儲存，遷移到 v2 後再輪替舊憑證。

登入以 HttpOnly Cookie 保存 8 小時的簽章工作階段。GitHub 憑證由 Worker 使用。草稿加密存於 `cms/studio` 分支。上傳圖片先放在 `cms/media`，與內容一起發布到 `main`。圖片限 1 MB 內的 JPG、PNG、WebP。所有寫入皆限制在允許的內容與圖片路徑。

詢價直接送到 `/api/inquiries`，受理後顯示編號，並以獨立加密檔存於 `cms/inquiries` 分支。老闆可在「客戶詢價」查看和聯絡客戶，使用上下頁取得較舊紀錄。此流程以站內紀錄受理，沒有另接 Email 自動通知服務，需定期查看後台。Gmail、郵件軟體與複製內容仍作為備援。詢價頁有格式驗證、重試去重、簡易機器人與流量限制。從產品或部位前往詢價會帶入分類及需求名稱，欄位仍可修改；20 秒未完成會保留內容供重試，郵件備援保持可用。

建置時會產生工作台、預覽模板和網站版本標記。所有 `/admin` 頁面與 API 經 Worker 驗證登入後提供。建置後執行 `node --test cms-auth/*.test.mjs` 可驗證儲存、合併、版本還原、部分發布、詢價及圖片流程。

改程式時直接推到 `main` 即可（推了就上線）。

## 本機建置

```bash
python3 _build/build_all3.py      # 輸出到 dist/
python3 -m http.server -d dist    # http://localhost:8000
```

## 本機內容工作台

Windows 可雙擊 `start-studio.cmd`。也可從此目錄執行 `python -B _build/studio.py`，再開啟 [本機工作台](http://127.0.0.1:8765)。工作台開啟時請保留啟動視窗。

本機工作台需 Python 3 與 Node.js 22 以上。Python 會呼叫同一支 Node 內容檢查程式，讓本機與線上使用相同 schema 與錯誤定位；缺少 Node 時會顯示安裝提示。線上 Worker 不需要 Python 執行環境。

1. 在「修改網站」選「首頁文字」，再選中文或英文。點預覽裡金色框線的主標或引言，即可修改。停止輸入後會自動儲存，畫面顯示儲存時間。
2. 在「產品管理」選「防水材料」，搜尋、新增、編輯或排序系列。產品代號自動產生。新增產品可先填中文，按「儲存並返回清單」直接存成草稿，之後再補英文。產品可從預覽隱藏並恢復顯示。
3. 按「檢查修改並送審」查看變更摘要與待補欄位，可直接前往補齊。內容檢查通過後按「下載送審檔」，把檔案交給網站維護人員確認與發布。

「復原上一步」可復原本次開啟工作台後的最近操作。產品編輯視窗關閉前會提醒尚未儲存的修改。草稿若與更新後的來源衝突，可先下載備份再重新載入。

本機版支援文字與結構化內容、備份合併及選擇性匯出。圖片上傳、詢價與發布歷史需使用線上後台。匯出檔如含 `studio-deletions.json`，由維護人員確認其中列出的刪除項目。

草稿保存在 Git 忽略的 `.ai-local/studio-draft.json`，工作台只在本機開啟。預覽使用官網模板，首頁輪播等依賴前端腳本的互動以靜態方式呈現。

## 規則

- **不要直接改 `dist/` 或在 GitHub 網頁上改 HTML**，下次建置會被蓋掉。
- 公司資訊只改 `content/company.json`。頁尾、聯絡頁、JSON-LD、`llms.txt` 會自動同步，英文版電話會自動轉成 +886 格式。
- 「X 大系列」「X 組色系」「X 套系統」依資料筆數自動計算，環氧頁標題與引言中的系統數量也會同步。
- 環氧 `id` 為 `primer`、`body` 的兩項是基礎層，不計入系統數量。
- 仿石塗層增減時，`_build/figures.py` 的剖面圖要手動更新。
- 文章中英文版用相同檔名對應。只有單一語言時，另一語言的切換連結會指向該語言的專欄列表。
- 非 `main` 分支的建置（`WORKERS_CI_BRANCH` 不是 `main`）會自動整站加上 `noindex`，`robots.txt` 擋全站。
- `/admin/` 以 `noindex` 標頭、`robots.txt` 排除。登入密碼與 GitHub 金鑰是 Cloudflare 上的 Secret：`ADMIN_PASSWORD`、`GITHUB_TOKEN`（`hujack153` 建立的 fine-grained token，只授權本 repo，Contents 讀寫）。
