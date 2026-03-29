/**
 * Content Script - DOM模式
 * 直接从DOM读取表格数据并自动翻页
 */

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

function sendProgress(progress: ScrapeProgress): void {
  chrome.runtime.sendMessage(progress).catch(() => {});
}

function sendResult(result: ScrapeResult): void {
  chrome.runtime.sendMessage(result).catch(() => {});
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 提取表头
function extractHeaders(): string[] {
  const headerSelectors = [
    'thead th',
    'thead td',
    '.ecom-table-thead th',
    '.ant-table-thead th',
    '.arco-table-header th',
    'tr:first-child th',
  ];

  for (const sel of headerSelectors) {
    const ths = document.querySelectorAll(sel);
    if (ths.length > 0) {
      const headers = Array.from(ths).map(th =>
        (th as HTMLElement).innerText?.trim() || th.textContent?.trim() || ''
      ).filter(h => h.length > 0);

      console.log('[罗盘助手] 提取表头:', headers);
      console.log('[罗盘助手] 表头列数:', headers.length);
      return headers;
    }
  }

  return [];
}

// 提取表格行
function extractRows(): string[][] {
  const rowSelectors = [
    'tbody tr',
    '.ecom-table-tbody tr',
    '.ant-table-tbody tr',
    '.arco-table-tbody tr',
  ];

  let rows: Element[] = [];
  for (const sel of rowSelectors) {
    const found = document.querySelectorAll(sel);
    if (found.length > 0) {
      rows = Array.from(found);
      break;
    }
  }

  if (rows.length === 0) return [];

  const validRows = rows
    .filter(row => {
      const classList = row.className || '';
      if (classList.includes('empty') || classList.includes('no-data') || classList.includes('hidden')) return false;
      const text = (row as HTMLElement).innerText?.trim() || '';
      if (text.length === 0 || text === '暂无数据') return false;

      const cells = row.querySelectorAll('td');
      return cells.length > 0;
    })
    .map(row => {
      const cells = row.querySelectorAll('td');
      return Array.from(cells).map(cell =>
        (cell as HTMLElement).innerText?.trim() || cell.textContent?.trim() || ''
      );
    });

  console.log('[罗盘助手] 提取数据行数:', validRows.length);
  if (validRows.length > 0) {
    console.log('[罗盘助手] 第一行列数:', validRows[0].length);
    console.log('[罗盘助手] 第一行数据:', validRows[0]);
  }

  return validRows;
}

// 查找分页器
function findPagination(): Element | null {
  const selectors = [
    '.ecom-pagination',
    '.ant-pagination',
    '.arco-pagination',
    '[class*="pagination"]',
  ];
  
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) return el;
  }
  return null;
}

// 查找下一页按钮
function findNextButton(pagination: Element): HTMLElement | null {
  const selectors = [
    '.ecom-pagination-next:not(.ecom-pagination-disabled)',
    '.ant-pagination-next:not(.ant-pagination-disabled)',
    '.arco-pagination-item-next:not([class*="disabled"])',
  ];
  
  for (const sel of selectors) {
    const btn = pagination.querySelector(sel) as HTMLElement;
    if (btn && !btn.classList.contains('disabled')) {
      return btn;
    }
  }
  
  return null;
}

async function scrapeAllData(): Promise<ScrapeResult> {
  try {
    sendProgress({
      type: "SCRAPE_PROGRESS",
      currentPage: 0,
      totalPages: 0,
      rowsCollected: 0,
      status: "scraping",
      message: "正在读取表格数据...",
    });

    await sleep(1000);

    const headers = extractHeaders();
    if (headers.length === 0) {
      return {
        type: "SCRAPE_RESULT",
        success: false,
        headers: [],
        rows: [],
        totalRows: 0,
        totalPages: 0,
        error: "未找到表格表头",
      };
    }

    const allRows: string[][] = [];
    let pageNum = 1;

    // 读取第一页
    const firstPageRows = extractRows();
    if (firstPageRows.length === 0) {
      return {
        type: "SCRAPE_RESULT",
        success: false,
        headers: [],
        rows: [],
        totalRows: 0,
        totalPages: 0,
        error: "未找到表格数据",
      };
    }

    allRows.push(...firstPageRows);
    console.log(`[罗盘助手] 第${pageNum}页: ${firstPageRows.length}条`);

    sendProgress({
      type: "SCRAPE_PROGRESS",
      currentPage: pageNum,
      totalPages: 0,
      rowsCollected: allRows.length,
      status: "scraping",
      message: `已抓取第 ${pageNum} 页，共 ${allRows.length} 条`,
    });

    // 查找分页器
    const pagination = findPagination();
    if (!pagination) {
      // 没有分页器，只有一页
      return {
        type: "SCRAPE_RESULT",
        success: true,
        headers,
        rows: allRows,
        totalRows: allRows.length,
        totalPages: 1,
      };
    }

    // 自动翻页
    while (true) {
      const nextBtn = findNextButton(pagination);
      if (!nextBtn) {
        console.log('[罗盘助手] 没有下一页按钮，结束');
        break;
      }

      // 点击下一页
      nextBtn.click();
      await sleep(2000);

      pageNum++;

      // 读取新页面的数据
      const newRows = extractRows();
      if (newRows.length === 0) {
        console.log('[罗盘助手] 新页面无数据，结束');
        break;
      }

      allRows.push(...newRows);
      console.log(`[罗盘助手] 第${pageNum}页: ${newRows.length}条，累计${allRows.length}条`);

      sendProgress({
        type: "SCRAPE_PROGRESS",
        currentPage: pageNum,
        totalPages: pageNum,
        rowsCollected: allRows.length,
        status: "scraping",
        message: `已抓取第 ${pageNum} 页，共 ${allRows.length} 条`,
      });

      if (pageNum >= 100) {
        console.log('[罗盘助手] 达到最大页数限制');
        break;
      }
    }

    // 去重
    const uniqueRows = Array.from(
      new Map(allRows.map((row, i) => [row.join('|'), row])).values()
    );

    sendProgress({
      type: "SCRAPE_PROGRESS",
      currentPage: pageNum,
      totalPages: pageNum,
      rowsCollected: uniqueRows.length,
      status: "done",
      message: `抓取完成！共 ${pageNum} 页，${uniqueRows.length} 条数据`,
    });

    return {
      type: "SCRAPE_RESULT",
      success: true,
      headers,
      rows: uniqueRows,
      totalRows: uniqueRows.length,
      totalPages: pageNum,
    };

  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "未知错误";
    return {
      type: "SCRAPE_RESULT",
      success: false,
      headers: [],
      rows: [],
      totalRows: 0,
      totalPages: 0,
      error: `抓取失败: ${errMsg}`,
    };
  }
}

// 初始化
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    console.log('[罗盘助手] Content script 初始化完成');
  });
}

chrome.runtime.onMessage.addListener((message: { action: string }, _sender, sendResponse) => {
  if (message.action === "START_SCRAPE") {
    scrapeAllData().then(sendResponse);
    return true;
  }
  
  if (message.action === "PING") {
    sendResponse({ status: "ok" });
    return false;
  }
});

console.log("[罗盘助手] Content script (DOM模式) 已加载");
