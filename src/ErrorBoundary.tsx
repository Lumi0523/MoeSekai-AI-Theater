import React from "react";

interface Props {
  children: React.ReactNode;
  scope: "root" | "stage";
  fallback?: React.ReactNode;
}
interface State { hasError: boolean; msg: string; key: number; }

export function reportClientError(info: unknown) {
  try {
    fetch("/api/client-error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ info, href: location.href, ua: navigator.userAgent, ts: Date.now() }),
    }).catch(() => {});
  } catch {}
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, msg: "", key: 0 };
  private timer: number | null = null;

  static getDerivedStateFromError(err: unknown): Partial<State> {
    return { hasError: true, msg: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }

  componentDidCatch(error: unknown, info: unknown) {
    reportClientError({ scope: this.props.scope, error: error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error), componentStack: (info as any)?.componentStack });
    if (this.props.scope === "stage") {
      // 舞台局部出错：3.5秒后自动重挂舞台组件，不影响整页对话
      if (this.timer) window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        this.setState(s => ({ hasError: false, msg: "", key: s.key + 1 }));
      }, 3500);
    }
  }

  componentWillUnmount() {
    if (this.timer) window.clearTimeout(this.timer);
  }

  render() {
    if (this.state.hasError) {
      if (this.props.scope === "stage") {
        return (
          <div className="absolute inset-0 z-10 flex items-end justify-center pb-56 pointer-events-none">
            <div className="rounded-full bg-white/90 px-5 py-2 text-xs text-[#235c82] shadow-lg border-2 border-white">
              舞台渲染刚刚抖了一下，正在自动恢复…（剧情和对话不受影响）
            </div>
          </div>
        );
      }
      return (
        <div className="fixed inset-0 z-[999] flex items-center justify-center bg-[#162338] text-white p-6">
          <div className="max-w-md w-full rounded-3xl border-2 border-white/80 bg-white/95 p-6 text-[#1e567d] shadow-2xl text-center space-y-4">
            <div className="text-xl font-bold">剧场界面刚刚卡住了</div>
            <p className="text-sm opacity-85 leading-relaxed">剧情对话已经自动保存在服务器，不会丢失。点下面按钮就能在原来的对话里接着演。</p>
            {this.state.msg && <div className="text-[11px] text-left break-all bg-sky-50 rounded-xl p-2.5 text-sky-800/80">{this.state.msg}</div>}
            <button
              onClick={() => location.reload()}
              className="rounded-full bg-gradient-to-r from-pink-400 to-cyan-400 px-8 py-2.5 text-white text-sm font-bold border-2 border-white shadow"
            >
              恢复剧场继续演出 ▶
            </button>
          </div>
        </div>
      );
    }
    return <React.Fragment key={this.state.key}>{this.props.children}</React.Fragment>;
  }
}
