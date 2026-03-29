import React, { useState, useEffect, useCallback, useRef } from "react";
import ReactMarkdown from "react-markdown";
import * as XLSX from "xlsx";

// ============================================================
// Types
// ============================================================

interface ScrapeProgress {
  type: "SCRAPE_PROGRESS";
  currentPage: number;
  totalPages: number;
  rowsCollected: number;
  status: "scraping" | "done" | "error";
  message: string;
}

interface ScrapeResult {
  type: "SCRAPE_RESULT";
  success: boolean;
  headers: string[];
  rows: string[][];
  totalRows: number;
  totalPages: number;
  error?: string;
}

interface AIStreamChunk {
  type: "AI_STREAM_CHUNK";
  content: string;
  done: boolean;
}

interface AIAnalysisResult {
  type: "AI_ANALYSIS_RESULT";
  success: boolean;
  content: string;
  error?: string;
}

type AppStatus = "idle" | "scraping" | "done" | "error";

// ============================================================
// App Component
// ============================================================

const App: React.FC = () => {
  // -- Scraping state --
  const [status, setStatus] = useState<AppStatus>("idle");
  const [progress, setProgress] = useState<ScrapeProgress | null>(null);
  const [scrapeData, setScrapeData] = useState<{
    headers: string[];
    rows: string[][];
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");

  // -- AI state --
  const [aiLoading, setAiLoading] = useState(false);
  const [aiContent, setAiContent] = useState<string>("");
  const [aiError, setAiError] = useState<string>("");
  const [customPrompt, setCustomPrompt] = useState<string>("");
  const [showPromptInput, setShowPromptInput] = useState(false);

  // -- Refs --
  const aiContentRef = useRef<HTMLDivElement>(null);

  // ============================================================
  // Listen for messages from background / content script
  // ============================================================

  useEffect(() => {
    const listener = (message: Record<string, unknown>) => {
      const msgType = message.type as string | undefined;

      if (msgType === "SCRAPE_PROGRESS") {
        const prog = message as unknown as ScrapeProgress;
        setProgress(prog);
        if (prog.status === "scraping") {
          setStatus("scraping");
        } else if (prog.status === "done") {
          setStatus("done");
        } else if (prog.status === "error") {
          setStatus("error");
          setErrorMsg(prog.message);
        }
      }

      if (msgType === "SCRAPE_RESULT") {
        const result = message as unknown as ScrapeResult;
        if (result.success) {
          setScrapeData({ headers: result.headers, rows: result.rows });
          setStatus("done");
        } else {
          setStatus("error");
          setErrorMsg(result.error ?? "抓取失败");
        }
      }

      if (msgType === "AI_STREAM_CHUNK") {
        const chunk = message as unknown as AIStreamChunk;
        setAiContent(chunk.content);
        if (chunk.done) {
          setAiLoading(false);
        }
        // Auto-scroll
        requestAnimationFrame(() => {
          if (aiContentRef.current) {
            aiContentRef.current.scrollTop =
              aiContentRef.current.scrollHeight;
          }
        });
      }
    };

    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  // ============================================================
  // Start Scraping
  // ============================================================

  const handleStartScrape = useCallback(() => {
    setStatus("scraping");
    setErrorMsg("");
    setScrapeData(null);
    setAiContent("");
    setAiError("");
    setProgress(null);

    chrome.runtime.sendMessage(
      { action: "START_SCRAPE" },
      (response: ScrapeResult | undefined) => {
        if (chrome.runtime.lastError) {
          setStatus("error");
          setErrorMsg(
            `通信失败: ${chrome.runtime.lastError.message}\n请确保已打开抖音罗盘直播间列表页面并刷新。`
          );
          return;
        }
        if (response) {
          if (response.success) {
            setScrapeData({
              headers: response.headers,
              rows: response.rows,
            });
            setStatus("done");
          } else {
            setStatus("error");
            setErrorMsg(response.error ?? "抓取失败");
          }
        }
      }
    );
  }, []);

  // ============================================================
  // Export Excel
  // ============================================================

  const handleExportExcel = useCallback(() => {
    if (!scrapeData) return;

    try {
      const { headers, rows } = scrapeData;

      // Build worksheet data: headers + all rows
      const wsData = [headers, ...rows];
      const ws = XLSX.utils.aoa_to_sheet(wsData);

      // Auto-size columns
      const colWidths = headers.map((h, colIdx) => {
        let maxLen = h.length;
        for (const row of rows) {
          const cellLen = (row[colIdx] ?? "").length;
          if (cellLen > maxLen) maxLen = cellLen;
        }
        return { wch: Math.min(Math.max(maxLen + 2, 10), 45) };
      });
      ws["!cols"] = colWidths;

      // Style header row (bold) — SheetJS community edition has limited style support
      // but column widths work fine.

      // Create workbook & add sheet
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "直播间数据");

      // Generate filename with timestamp
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
      const filename = `抖音罗盘直播间数据_${timestamp}.xlsx`;

      // Trigger download
      XLSX.writeFile(wb, filename);
    } catch (err) {
      const errMsg =
        err instanceof Error ? err.message : "未知导出错误";
      setErrorMsg(`导出Excel失败: ${errMsg}`);
    }
  }, [scrapeData]);

  // ============================================================
  // AI Analysis
  // ============================================================

  const handleAIAnalysis = useCallback(() => {
    if (!scrapeData) return;

    setAiLoading(true);
    setAiContent("");
    setAiError("");

    chrome.runtime.sendMessage(
      {
        action: "AI_ANALYZE",
        headers: scrapeData.headers,
        rows: scrapeData.rows,
        userPrompt: customPrompt.trim() || undefined,
      },
      (response: AIAnalysisResult | undefined) => {
        if (chrome.runtime.lastError) {
          setAiLoading(false);
          setAiError(`AI通信失败: ${chrome.runtime.lastError.message}`);
          return;
        }
        if (response && !response.success) {
          setAiLoading(false);
          setAiError(response.error ?? "AI分析失败");
        }
        // Successful content arrives via streaming chunks
      }
    );
  }, [scrapeData, customPrompt]);

  // ============================================================
  // Computed
  // ============================================================

  const progressPercent =
    progress && progress.totalPages > 0
      ? Math.min(
          Math.round((progress.currentPage / progress.totalPages) * 100),
          100
        )
      : 0;

  const hasData = scrapeData !== null && scrapeData.rows.length > 0;
  const isScraping = status === "scraping";

  // ============================================================
  // Render
  // ============================================================

  return (
    <div className="app">
      {/* ---- Header ---- */}
      <header className="app-header">
        <h1>抖音罗盘数据助手</h1>
        <p>直播间数据抓取 / Excel导出 / AI智能分析</p>
      </header>

      <div className="app-content">
        {/* ---- Status Bar ---- */}
        <div className="status-bar fade-in">
          <span className={`status-dot ${status}`} />
          <span className="status-text">
            {status === "idle" &&
              "就绪 - 请确保已打开抖音罗盘直播间列表页面"}
            {status === "scraping" &&
              (progress?.message ?? "正在抓取数据...")}
            {status === "done" &&
              `抓取完成 - ${scrapeData?.rows.length ?? 0} 条数据`}
            {status === "error" && "出现错误"}
          </span>
          {hasData && (
            <span className="status-badge">
              {scrapeData!.rows.length} 条
            </span>
          )}
        </div>

        {/* ---- Error ---- */}
        {errorMsg && (
          <div className="error-message fade-in">
            <span className="error-icon">&#9888;</span>
            <span style={{ whiteSpace: "pre-wrap" }}>{errorMsg}</span>
          </div>
        )}

        {/* ---- Progress Bar ---- */}
        {isScraping && progress && (
          <div className="progress-container fade-in">
            <div className="progress-bar-wrapper">
              <div
                className="progress-bar-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="progress-text">
              第 {progress.currentPage} 页 / 共 {progress.totalPages} 页
              &nbsp;&middot;&nbsp; 已抓取 {progress.rowsCollected} 条
            </div>
          </div>
        )}

        {/* ---- Action Buttons ---- */}
        <div className="action-buttons">
          <button
            className="btn btn-primary"
            onClick={handleStartScrape}
            disabled={isScraping}
          >
            {isScraping ? (
              <>
                <span className="spinner" />
                正在抓取数据...
              </>
            ) : (
              <>
                <span className="btn-icon">&#128269;</span>
                {hasData ? "重新抓取数据" : "开始抓取数据"}
              </>
            )}
          </button>

          <div className="btn-row">
            <button
              className="btn btn-success"
              onClick={handleExportExcel}
              disabled={!hasData || isScraping}
            >
              <span className="btn-icon">&#128196;</span>
              导出Excel
            </button>

            <button
              className="btn btn-ai"
              onClick={handleAIAnalysis}
              disabled={!hasData || isScraping || aiLoading}
            >
              {aiLoading ? (
                <>
                  <span className="spinner" />
                  AI分析中...
                </>
              ) : (
                <>
                  <span className="btn-icon">&#129302;</span>
                  AI分析
                </>
              )}
            </button>
          </div>
        </div>

        {/* ---- Data Summary ---- */}
        {hasData && (
          <div className="data-summary fade-in">
            <h3>数据概览</h3>
            <div className="summary-grid">
              <div className="summary-item">
                <div className="summary-value">
                  {scrapeData!.rows.length}
                </div>
                <div className="summary-label">数据条数</div>
              </div>
              <div className="summary-item">
                <div className="summary-value">
                  {scrapeData!.headers.length}
                </div>
                <div className="summary-label">字段数</div>
              </div>
              <div className="summary-item">
                <div className="summary-value">
                  {progress?.totalPages ?? 1}
                </div>
                <div className="summary-label">总页数</div>
              </div>
            </div>
          </div>
        )}

        {/* ---- Custom AI Prompt ---- */}
        {hasData && (
          <div className="fade-in" style={{ marginBottom: 12 }}>
            <button
              className="btn"
              style={{
                background: "transparent",
                color: "var(--primary)",
                padding: "6px 0",
                fontSize: 12,
                justifyContent: "flex-start",
              }}
              onClick={() => setShowPromptInput(!showPromptInput)}
            >
              {showPromptInput ? "\u25BC" : "\u25B6"} 自定义AI分析提示词
            </button>
            {showPromptInput && (
              <textarea
                className="ai-prompt-input"
                placeholder="输入自定义分析提示词，例如：请重点分析投放ROI和转化率数据..."
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
              />
            )}
          </div>
        )}

        {/* ---- AI Analysis Section ---- */}
        {(aiContent || aiLoading || aiError) && (
          <div className="ai-section fade-in">
            <div className="ai-section-header">
              <h3>
                <span>&#129302;</span> AI分析报告
                <span className="ai-badge">AI</span>
              </h3>
              {aiLoading && <span className="spinner dark" />}
            </div>
            <div className="ai-content" ref={aiContentRef}>
              {aiError && (
                <div className="error-message">
                  <span className="error-icon">&#9888;</span>
                  <span>{aiError}</span>
                </div>
              )}
              {aiContent ? (
                <ReactMarkdown>{aiContent}</ReactMarkdown>
              ) : (
                !aiError && (
                  <div className="ai-placeholder">
                    <div className="ai-placeholder-icon">&#129302;</div>
                    <div>AI正在分析您的直播间数据...</div>
                  </div>
                )
              )}
            </div>
          </div>
        )}

        {/* ---- AI Placeholder (before analysis) ---- */}
        {!aiContent && !aiLoading && !aiError && hasData && (
          <div className="ai-section fade-in">
            <div className="ai-section-header">
              <h3>
                <span>&#129302;</span> AI分析报告
                <span className="ai-badge">AI</span>
              </h3>
            </div>
            <div className="ai-content">
              <div className="ai-placeholder">
                <div className="ai-placeholder-icon">&#128202;</div>
                <div>
                  点击上方 &ldquo;AI分析&rdquo; 按钮，生成智能分析报告
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ---- Footer ---- */}
      <footer className="app-footer">抖音罗盘数据助手 v1.0.0</footer>
    </div>
  );
};

export default App;
