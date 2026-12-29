import { memo, useEffect, useRef, useState } from 'react';
import { Clock, EyeOff, MessageSquare, Send } from 'lucide-react';
import { formatTimeSec, type ChatMessage } from '@wlauncher/shared';
import { getCurrentVideoTime, subscribeVideoTime } from '../lib/videoClock';
import { UserAvatar } from './UserAvatar';

// Tiny isolated subscriber so the timestamp pill updates 1x/sec with ZERO re-renders of ChatPanel or App!
const VideoTimestampToggle = memo(function VideoTimestampToggle({
  active,
  onToggle,
}: {
  active: boolean;
  onToggle: () => void;
}) {
  const [sec, setSec] = useState<number>(() => getCurrentVideoTime());
  useEffect(() => subscribeVideoTime(setSec), []);
  return (
    <button
      type="button"
      onClick={onToggle}
      className={`text-[10px] px-2 py-1 rounded-md flex items-center gap-1 transition cursor-pointer ${
        active
          ? 'wl-pill-active'
          : 'text-slate-500 hover:text-slate-300'
      }`}
      title="Attach current video timestamp to messages"
    >
      <Clock className="w-3 h-3" />
      {formatTimeSec(sec)}
    </button>
  );
});

const CHAT_EMOJIS = ['🔥', '😂', '😭', '😱', '❤️', '👏'];

function SpoilerAwareText({ text }: { text: string }) {
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const parts = text.split(/(\|\|[^|]+\|\|)/g);

  return (
    <span>
      {parts.map((part, idx) => {
        if (part.startsWith('||') && part.endsWith('||') && part.length > 4) {
          const inner = part.slice(2, -2);
          const isOpen = Boolean(revealed[idx]);
          return (
            <button
              key={idx}
              type="button"
              onClick={() => setRevealed((prev) => ({ ...prev, [idx]: !prev[idx] }))}
              className={`inline px-1.5 py-0.5 rounded text-xs transition cursor-pointer ${
                isOpen
                  ? 'bg-white/10 text-slate-100'
                  : 'bg-slate-700 text-transparent hover:bg-slate-600 select-none'
              }`}
              title={isOpen ? 'Hide spoiler' : 'Click to reveal spoiler'}
            >
              {inner}
            </button>
          );
        }
        return <span key={idx}>{part}</span>;
      })}
    </span>
  );
}

interface ChatPanelProps {
  roomName: string;
  messages: ChatMessage[];
  hasMedia: boolean;
  onSendMessage: (text: string, videoTimeSec?: number) => void;
  onSendReaction: (emoji: string) => void;
  onSeekToTimestamp: (sec: number) => void;
}

export const ChatPanel = memo(function ChatPanel({
  roomName,
  messages,
  hasMedia,
  onSendMessage,
  onSendReaction,
  onSeekToTimestamp,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [includeTimestamp, setIncludeTimestamp] = useState(true);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const lastMessageId = messages[messages.length - 1]?.id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lastMessageId]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    onSendMessage(clean, hasMedia && includeTimestamp ? getCurrentVideoTime() : undefined);
    setText('');
  };

  return (
    <aside className="w-full h-full wl-bg-panel border-l flex flex-col">
      {/* Header */}
      <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className="w-4 h-4 wl-accent-text shrink-0" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 truncate">
            #{roomName} Chat
          </h3>
        </div>
        <span className="text-[10px] text-slate-500 flex items-center gap-1" title="Wrap spoilers in ||like this||">
          <EyeOff className="w-3 h-3" />
          ||spoiler||
        </span>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.map((msg) => {
          if (msg.isSystem) {
            return (
              <div key={msg.id} className="text-[11px] text-slate-400 bg-white/[0.03] border border-white/5 rounded-lg px-2.5 py-1.5">
                {msg.text}
              </div>
            );
          }

          const clockStr = new Date(msg.timestampMs).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          });

          return (
            <div key={msg.id} className="flex items-start gap-2.5 group">
              <UserAvatar
                name={msg.senderName}
                avatarUrl={msg.avatarUrl}
                className="w-7 h-7 mt-0.5"
                iconClassName="w-3.5 h-3.5"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-semibold text-white">{msg.senderName}</span>
                  <span className="text-[10px] text-slate-500">{clockStr}</span>
                  {msg.videoTimeSec !== undefined && (
                    <button
                      type="button"
                      onClick={() => onSeekToTimestamp(msg.videoTimeSec!)}
                      className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-zinc-200 transition cursor-pointer"
                      title="Jump video to this timestamp"
                    >
                      @{formatTimeSec(msg.videoTimeSec)}
                    </button>
                  )}
                </div>
                <p className="text-xs text-slate-200 break-words leading-relaxed mt-0.5">
                  <SpoilerAwareText text={msg.text} />
                </p>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {/* Quick Reactions + Input */}
      <div className="p-3 border-t border-white/[0.08] space-y-2 wl-bg-input">
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {CHAT_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => onSendReaction(emoji)}
                className="w-7 h-7 rounded-lg hover:bg-white/10 text-sm flex items-center justify-center transition cursor-pointer"
                title={`Burst ${emoji} over video`}
              >
                {emoji}
              </button>
            ))}
          </div>
          {hasMedia && (
            <VideoTimestampToggle
              active={includeTimestamp}
              onToggle={() => setIncludeTimestamp((v) => !v)}
            />
          )}
        </div>

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={`Message #${roomName}...`}
            maxLength={1000}
            className="flex-1 wl-bg-elevated border focus:border-white/30 rounded-xl px-3 py-2 text-xs text-white outline-none"
          />
          <button
            type="submit"
            disabled={!text.trim()}
            className="p-2 rounded-xl wl-btn-accent disabled:opacity-40 cursor-pointer"
            aria-label="Send message"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </aside>
  );
});
