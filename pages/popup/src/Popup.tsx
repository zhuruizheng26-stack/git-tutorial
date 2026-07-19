import { withErrorBoundary, withSuspense } from '@extension/shared';
import { ErrorDisplay, LoadingSpinner } from '@extension/ui';
import { useEffect, useState } from 'react';

type CozeTemplateRecord = {
  bgImg: string;
  appType: string;
  title: string;
  author: string;
  desc: string;
  price: string | number;
  copyCount: number;
};

const COZE_TEMPLATE_ORIGIN = 'https://www.coze.cn';
const COZE_TEMPLATE_PATH = '/template';
const CSV_HEADERS: Array<keyof CozeTemplateRecord> = [
  'bgImg',
  'appType',
  'title',
  'author',
  'desc',
  'price',
  'copyCount',
];

const isCozeTemplatePage = (url?: string): boolean => {
  if (!url) {
    return false;
  }

  try {
    const parsedUrl = new URL(url);
    const normalizedPath = parsedUrl.pathname.replace(/\/+$/, '') || '/';
    return parsedUrl.origin === COZE_TEMPLATE_ORIGIN && normalizedPath === COZE_TEMPLATE_PATH;
  } catch {
    return false;
  }
};

const escapeCsvCell = (value: string | number): string => {
  const stringValue = String(value);
  const formulaSafeValue = /^[=+\-@\t\r]/.test(stringValue) ? `'${stringValue}` : stringValue;
  return `"${formulaSafeValue.replace(/"/g, '""')}"`;
};

const downloadCsv = (records: CozeTemplateRecord[]): void => {
  const csvRows = [
    CSV_HEADERS.map(escapeCsvCell).join(','),
    ...records.map(record => CSV_HEADERS.map(header => escapeCsvCell(record[header])).join(',')),
  ];
  const csvBlob = new Blob([`\uFEFF${csvRows.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const downloadUrl = URL.createObjectURL(csvBlob);
  const downloadLink = document.createElement('a');

  downloadLink.href = downloadUrl;
  downloadLink.download = `coze-template-data-${new Date().toISOString().slice(0, 10)}.csv`;
  downloadLink.click();
  URL.revokeObjectURL(downloadUrl);
};

const Popup = () => {
  const [isTemplatePage, setIsTemplatePage] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    chrome.tabs
      .query({ currentWindow: true, active: true })
      .then(([activeTab]) => {
        setIsTemplatePage(isCozeTemplatePage(activeTab?.url));
      })
      .catch(error => {
        console.error('获取当前页面失败：', error);
        setStatusMessage('无法获取当前页面信息。');
      });
  }, []);

  const getCozeTemplateData = async () => {
    setIsLoading(true);
    setStatusMessage('');

    try {
      const [activeTab] = await chrome.tabs.query({ currentWindow: true, active: true });

      if (!activeTab?.id || !isCozeTemplatePage(activeTab.url)) {
        setIsTemplatePage(false);
        throw new Error('请在 Coze 模板页面使用此功能。');
      }

      const [{ result: templateRecords }] = await chrome.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: async (): Promise<CozeTemplateRecord[]> => {
          const MAX_SCROLL_ATTEMPTS = 50;
          const REQUIRED_STABLE_ATTEMPTS = 6;
          const CONTENT_LOAD_DELAY_MS = 750;
          const normalizeText = (element: Element | undefined | null): string =>
            element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
          const normalizeCopyCount = (copyCountText: string): number => {
            const normalizedCopyCount = copyCountText.replace(/,/g, '').trim();
            const hasThousandsSuffix = /K$/i.test(normalizedCopyCount);
            const numericText = normalizedCopyCount.replace(/K$/i, '');
            const numericCopyCount = Number(numericText);

            if (!Number.isFinite(numericCopyCount)) {
              return 0;
            }

            return hasThousandsSuffix ? numericCopyCount * 1000 : numericCopyCount;
          };
          const collectVisibleRecords = (): CozeTemplateRecord[] =>
            Array.from(document.querySelectorAll('article'))
              .map(article => {
                const root = article.firstElementChild;
                const imageSection = root?.children[0];
                const contentSection = root?.children[1];
                const titleSection = contentSection?.children[0];
                const authorSection = contentSection?.children[1];
                const descriptionSection = contentSection?.children[2];
                const footerSection = descriptionSection?.children[1];
                const backgroundImage = imageSection?.querySelector('img');
                const priceText = normalizeText(footerSection?.children[0]);
                const copyCountText = normalizeText(footerSection?.children[1]?.querySelector('span'));

                if (
                  !backgroundImage ||
                  !titleSection?.children[0] ||
                  !titleSection.children[1] ||
                  !descriptionSection?.children[0] ||
                  !footerSection?.children[0]
                ) {
                  return null;
                }

                return {
                  bgImg:
                    backgroundImage.currentSrc ||
                    backgroundImage.getAttribute('src') ||
                    backgroundImage.getAttribute('data-src') ||
                    '',
                  appType: normalizeText(titleSection.children[1]),
                  title: normalizeText(titleSection.children[0]),
                  author: normalizeText(authorSection?.children[1]),
                  desc: normalizeText(descriptionSection.children[0]),
                  price: priceText === '免费复制' ? 0 : priceText,
                  copyCount: normalizeCopyCount(copyCountText),
                };
              })
              .filter((record): record is CozeTemplateRecord => record !== null);
          const findScrollContainer = (): HTMLElement => {
            let candidateElement = document.querySelector('article')?.parentElement ?? null;

            while (candidateElement && candidateElement !== document.body) {
              const overflowY = window.getComputedStyle(candidateElement).overflowY;

              if (/(auto|scroll)/.test(overflowY) && candidateElement.scrollHeight > candidateElement.clientHeight) {
                return candidateElement;
              }

              candidateElement = candidateElement.parentElement;
            }

            return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
          };
          const getRecordKey = (record: CozeTemplateRecord): string =>
            JSON.stringify([record.bgImg, record.appType, record.title, record.author, record.desc]);
          const collectedRecords = new Map<string, CozeTemplateRecord>();
          const scrollContainer = findScrollContainer();
          const originalScrollTop = scrollContainer.scrollTop;
          let previousRecordCount = -1;
          let previousScrollHeight = -1;
          let stableAttemptCount = 0;

          for (let attempt = 0; attempt < MAX_SCROLL_ATTEMPTS; attempt += 1) {
            collectVisibleRecords().forEach(record => {
              collectedRecords.set(getRecordKey(record), record);
            });

            const currentRecordCount = collectedRecords.size;
            const currentScrollHeight = scrollContainer.scrollHeight;

            if (currentRecordCount === previousRecordCount && currentScrollHeight === previousScrollHeight) {
              stableAttemptCount += 1;
            } else {
              stableAttemptCount = 0;
            }

            if (stableAttemptCount >= REQUIRED_STABLE_ATTEMPTS) {
              break;
            }

            previousRecordCount = currentRecordCount;
            previousScrollHeight = currentScrollHeight;
            scrollContainer.scrollTop = currentScrollHeight;

            await new Promise<void>(resolve => {
              window.setTimeout(resolve, CONTENT_LOAD_DELAY_MS);
            });
          }

          collectVisibleRecords().forEach(record => {
            collectedRecords.set(getRecordKey(record), record);
          });
          scrollContainer.scrollTop = originalScrollTop;

          return Array.from(collectedRecords.values());
        },
      });

      if (!templateRecords?.length) {
        throw new Error('当前页面未找到可导出的模板数据。');
      }

      downloadCsv(templateRecords);
      setStatusMessage(`已下载 ${templateRecords.length} 条模板数据。`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : '获取模板数据失败。';
      console.error('获取 Coze 模板数据失败：', error);
      setStatusMessage(errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main className="p-4">
      <button
        type="button"
        className="flex min-w-[260px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-200 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-indigo-300 active:translate-y-0 disabled:cursor-not-allowed disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none disabled:hover:translate-y-0"
        disabled={!isTemplatePage || isLoading}
        onClick={getCozeTemplateData}>
        {isLoading ? (
          <svg
            aria-hidden="true"
            className="size-4 animate-spin"
            viewBox="0 0 24 24"
            fill="none"
            xmlns="http://www.w3.org/2000/svg">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.3" />
            <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          </svg>
        ) : (
          <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path
              d="M12 3v12m0 0 4-4m-4 4-4-4M5 19h14"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        获取coze模板数据
      </button>
      {statusMessage && <p role="status">{statusMessage}</p>}
    </main>
  );
};

export default withErrorBoundary(withSuspense(Popup, <LoadingSpinner />), ErrorDisplay);
