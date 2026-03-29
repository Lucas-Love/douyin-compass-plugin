/**
 * Background Service Worker
 *
 * 负责：
 * 1. 转发 popup ↔ content script 消息
 * 2. 调用 AI 分析 API（从 background 发起避免 CORS 问题）
 */

// ============================================================
// Types
// ============================================================

interface AIAnalysisRequest {
  action: "AI_ANALYZE";
  headers: string[];
  rows: string[][];
  userPrompt?: string;
}

interface AIAnalysisResponse {
  type: "AI_ANALYSIS_RESULT";
  success: boolean;
  content: string;
  error?: string;
}

interface AIStreamChunk {
  type: "AI_STREAM_CHUNK";
  content: string;
  done: boolean;
}

// ============================================================
// AI API Configuration
// ============================================================

const AI_API_URL = "https://api.bltcy.ai/v1/messages";
const AI_API_KEY = "sk-b8TXTHnisTyvsIvaooys2QgJSapRlHZcsnt6EODFQqjKo2IH";
const AI_MODEL = "claude-sonnet-4-6";

// ============================================================
// Build Analysis Prompt
// ============================================================

function buildAnalysisPrompt(
  headers: string[],
  rows: string[][],
  userPrompt?: string
): string {
  const headerLine = headers.join(" | ");

  // Limit rows to avoid token overflow, prioritize first and last
  let dataLines: string;
  if (rows.length <= 200) {
    dataLines = rows.map((row) => row.join(" | ")).join("\n");
  } else {
    const first100 = rows.slice(0, 100).map((r) => r.join(" | "));
    const last100 = rows.slice(-100).map((r) => r.join(" | "));
    dataLines =
      first100.join("\n") +
      `\n... (省略中间 ${rows.length - 200} 条数据) ...\n` +
      last100.join("\n");
  }

  const dataSection = `## 数据表头\n${headerLine}\n\n## 数据内容（共${rows.length}条）\n${dataLines}`;

  if (userPrompt && userPrompt.trim()) {
    return `${userPrompt.trim()}\n\n${dataSection}`;
  }

  return `你是一位专业的电商直播数据分析师。请对以下抖音罗盘直播间数据进行深入分析，并生成一份详细的洞察报告。

请从以下维度进行分析：

1. **整体概览**：数据的整体表现情况总结
2. **GMV分析**：成交金额的分布和趋势，找出高低峰值
3. **流量分析**：观看次数、曝光人数的表现，流量来源效率
4. **转化分析**：从曝光到成交的转化效率，漏斗分析
5. **投放效率**：投放消耗与产出的ROI分析，投入产出比
6. **直播时长分析**：不同直播时长对效果的影响规律
7. **Top直播间排名**：表现最好和最差的直播间对比分析
8. **核心发现**：3-5条关键数据洞察
9. **优化建议**：基于数据给出5-8条可执行的优化建议

请用数据说话，给出具体的数字和占比。使用 Markdown 格式排版。

${dataSection}`;
}

// ============================================================
// AI API Call (Streaming)
// ============================================================

async function callAIAPI(
  headers: string[],
  rows: string[][],
  userPrompt?: string
): Promise<AIAnalysisResponse> {
  try {
    const prompt = buildAnalysisPrompt(headers, rows, userPrompt);

    const response = await fetch(AI_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": AI_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: AI_MODEL,
        system: "你是一位专业的电商直播数据分析专家，擅长分析抖音罗盘直播间数据。请使用Markdown格式输出分析报告，内容要详实、有数据支撑、有可执行的建议。输出请用中文。",
        messages: [
          {
            role: "user",
            content: prompt,
          },
        ],
        stream: true,
        max_tokens: 4096,
        temperature: 0.7,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `API请求失败 (HTTP ${response.status}): ${errorText.slice(0, 200)}`
      );
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error("无法读取API响应流");
    }

    const decoder = new TextDecoder();
    let fullContent = "";
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      // Process complete lines from buffer
      const lines = buffer.split("\n");
      // Keep the last potentially incomplete line in the buffer
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data: ")) continue;

        const data = trimmed.slice(6);
        if (data === "[DONE]") continue;

        try {
          const parsed = JSON.parse(data);
          // Anthropic streaming format
          if (parsed.type === "content_block_delta" && parsed.delta?.text) {
            const content = parsed.delta.text;
            fullContent += content;
            chrome.runtime
              .sendMessage({
                type: "AI_STREAM_CHUNK",
                content: fullContent,
                done: false,
              } satisfies AIStreamChunk)
              .catch(() => {});
          }
        } catch {
          // Skip malformed JSON chunks
        }
      }
    }

    // Process any remaining buffer content
    if (buffer.trim()) {
      const trimmed = buffer.trim();
      if (trimmed.startsWith("data: ") && trimmed.slice(6) !== "[DONE]") {
        try {
          const parsed = JSON.parse(trimmed.slice(6));
          const content = parsed.choices?.[0]?.delta?.content ?? "";
          if (content) {
            fullContent += content;
          }
        } catch {
          // ignore
        }
      }
    }

    // Send final completion signal
    chrome.runtime
      .sendMessage({
        type: "AI_STREAM_CHUNK",
        content: fullContent,
        done: true,
      } satisfies AIStreamChunk)
      .catch(() => {});

    return {
      type: "AI_ANALYSIS_RESULT",
      success: true,
      content: fullContent,
    };
  } catch (error) {
    const errMsg =
      error instanceof Error ? error.message : "未知错误";
    console.error("[罗盘助手] AI分析失败:", error);

    // Notify popup of error
    chrome.runtime
      .sendMessage({
        type: "AI_STREAM_CHUNK",
        content: "",
        done: true,
      } satisfies AIStreamChunk)
      .catch(() => {});

    return {
      type: "AI_ANALYSIS_RESULT",
      success: false,
      content: "",
      error: `AI分析失败: ${errMsg}`,
    };
  }
}

// ============================================================
// Message Handling
// ============================================================

chrome.runtime.onMessage.addListener(
  (
    message: Record<string, unknown>,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void
  ) => {
    const action = message.action as string | undefined;
    const type = message.type as string | undefined;

    // Forward scrape command from popup to content script
    if (action === "START_SCRAPE") {
      chrome.tabs.query(
        { active: true, currentWindow: true },
        (tabs) => {
          const tab = tabs[0];
          const tabId = tab?.id;

          if (!tabId) {
            sendResponse({
              type: "SCRAPE_RESULT",
              success: false,
              error: "未找到活动标签页",
            });
            return;
          }

          // Verify we're on the correct domain
          const tabUrl = tab.url ?? "";
          if (!tabUrl.includes("compass.jinritemai.com")) {
            sendResponse({
              type: "SCRAPE_RESULT",
              success: false,
              error:
                "请先打开抖音罗盘页面 (compass.jinritemai.com)，再进行数据抓取。",
            });
            return;
          }

          chrome.tabs.sendMessage(
            tabId,
            { action: "START_SCRAPE" },
            (response) => {
              if (chrome.runtime.lastError) {
                sendResponse({
                  type: "SCRAPE_RESULT",
                  success: false,
                  error: `无法连接到页面内容脚本: ${chrome.runtime.lastError.message}。\n请尝试刷新页面后重试。`,
                });
                return;
              }
              sendResponse(response);
            }
          );
        }
      );
      return true; // async
    }

    // Handle AI analysis request from popup
    if (action === "AI_ANALYZE") {
      const aiReq = message as unknown as AIAnalysisRequest;
      callAIAPI(
        aiReq.headers,
        aiReq.rows,
        aiReq.userPrompt
      ).then((result) => {
        sendResponse(result);
      });
      return true; // async
    }

    // Forward progress/result messages (content → popup passthrough)
    if (type === "SCRAPE_PROGRESS" || type === "SCRAPE_RESULT") {
      return false;
    }

    // Ping
    if (action === "PING") {
      sendResponse({ status: "ok" });
      return false;
    }
  }
);

// ============================================================
// Service Worker Lifecycle
// ============================================================

chrome.runtime.onInstalled.addListener((details) => {
  console.log(
    `[罗盘助手] 插件已${details.reason === "install" ? "安装" : "更新"}`
  );
});

export {};
