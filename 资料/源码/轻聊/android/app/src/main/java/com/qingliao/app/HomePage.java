package com.qingliao.app;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.List;

/**
 * 主页：公共聊天室入口、公告、提示、其他入口。
 * 对应网页版手机端的第一屏。
 */
public class HomePage extends Page {

    private Api.Room publicRoom;
    private int online = 0;
    private String anTitle = "", anContent = "";

    public HomePage(MainActivity a) {
        super(a);
    }

    @Override
    public void load() {
        act.runBg(new Runnable() {
            public void run() {
                try {
                    List<Api.Room> rooms = act.api().rooms();
                    // 服务端 /api/rooms 会下发 publicRoomId（唯一正确的公共大厅）。
                    // 必须先按这个 ID 找；历史遗留多个 public 房间时，按列表第一个取会
                    // 取到被解散/空置的那个，主页看起来就像公共大厅坏了。
                    String pid = act.api().publicRoomId;
                    Api.Room pub = null;
                    for (int i = 0; i < rooms.size(); i++) {
                        Api.Room r = rooms.get(i);
                        if ("public".equals(r.kind) && pid != null && pid.equals(r.id)) {
                            pub = r;
                            break;
                        }
                    }
                    // 服务端没下发 ID 时的兜底：只在未解散的 public 里挑，仍绝不拿
                    // 第一个普通房间顶替（避免「Bug反馈」被当成公共大厅）。
                    if (pub == null) {
                        for (int i = 0; i < rooms.size(); i++) {
                            Api.Room r = rooms.get(i);
                            if ("public".equals(r.kind) && !r.dissolved) { pub = r; break; }
                        }
                    }
                    publicRoom = pub;
                    try {
                        online = act.api().onlineCount();
                    } catch (Exception ignored) {
                    }
                    try {
                        org.json.JSONObject v = act.api().version();
                        org.json.JSONObject an = v.optJSONObject("announcement");
                        if (an != null && an.optBoolean("enabled", false)) {
                            anTitle = an.optString("title", "公告");
                            anContent = an.optString("content", "");
                        }
                    } catch (Exception ignored) {
                    }
                    act.ui(new Runnable() {
                        public void run() { render(); }
                    });
                } catch (final Api.ApiException e) {
                    act.ui(new Runnable() {
                        public void run() { showError(e.getMessage()); }
                    });
                }
            }
        });
    }

    @Override
    public void onShow() {
        load();
    }

    private void render() {
        clear();

        /* ---- 公共聊天室（kind=public 才显示；拿不到就如实提示，不顶替） ---- */
        final String pubName = (publicRoom != null && publicRoom.name != null
                && publicRoom.name.length() > 0) ? publicRoom.name : "公共聊天室";
        LinearLayout c1 = Ui.card(act);
        c1.setLayoutParams(Ui.cardLp());
        if (publicRoom != null) {
            c1.setClickable(true);
            c1.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) {
                    act.openRoom(publicRoom.id, pubName);
                }
            });
            LinearLayout r1 = Ui.row(act);
            r1.addView(Ui.bold(act, pubName, 15.5f, Ui.fg));
            r1.addView(Ui.gapW(act, 8));
            r1.addView(Ui.badge(act, "全员可发言"));
            r1.addView(Ui.gapW(act, 6));
            r1.addView(Ui.badge(act, online + " 人同时在线"));
            r1.addView(Ui.spacer(act));
            r1.addView(Ui.text(act, "›", 18, Ui.fg3));
            c1.addView(r1);
            c1.addView(Ui.gap(act, 7));
            c1.addView(Ui.text(act, publicRoom.memberCount + " 人已加入 · 所有登录用户均可发送文字/图片/视频/文件",
                    12.5f, Ui.fg3));
        } else {
            LinearLayout r1 = Ui.row(act);
            r1.addView(Ui.bold(act, "公共聊天室", 15.5f, Ui.fg));
            r1.addView(Ui.spacer(act));
            c1.addView(r1);
            c1.addView(Ui.gap(act, 7));
            c1.addView(Ui.text(act, "暂时连不上公共聊天室，下拉刷新或稍后再进", 12.5f, Ui.fg3));
        }
        box.addView(c1);

        /* ---- 官方公告（有内容才显示） ---- */
        if (anContent != null && anContent.length() > 0) {
            LinearLayout ca = Ui.card(act);
            ca.setLayoutParams(Ui.cardLp());
            ca.addView(Ui.cardHead(act, (anTitle.length() > 0 ? anTitle : "公告")));
            ca.addView(Ui.gap(act, 8));
            ca.addView(Ui.text(act, anContent, 13, Ui.fg2));
            box.addView(ca);
        }

        /* ---- 提示 ---- */
        LinearLayout c2 = Ui.card(act);
        c2.setLayoutParams(Ui.cardLp());
        c2.addView(Ui.cardHead(act, "提示"));
        c2.addView(Ui.gap(act, 9));
        String[] tips = {
                "公共聊天室对所有登录用户开放，无需加入即可发言。",
                "单文件上限 200MB，支持分片上传与断点续传。",
                "消息发送后 2 分钟内可撤回；删除仅对自己隐藏，直接删除可随时彻底清除。"
        };
        for (int i = 0; i < tips.length; i++) {
            TextView t = Ui.text(act, tips[i], 13, Ui.fg2);
            c2.addView(t);
            if (i < tips.length - 1) c2.addView(Ui.gap(act, 5));
        }
        box.addView(c2);

        /* ---- 其他入口 ---- */
        LinearLayout c4 = Ui.card(act);
        c4.setLayoutParams(Ui.cardLp());
        c4.addView(Ui.cardHead(act, "其他入口"));
        c4.addView(Ui.gap(act, 8));

        TextView e1 = Ui.text(act, "进入「我的房间」→ 创建或加入自定义房间", 14, Ui.accentText);
        e1.setPadding(0, Ui.dp(6), 0, Ui.dp(6));
        e1.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                act.select(1);
            }
        });
        c4.addView(e1);
        c4.addView(Ui.hline(act));
        TextView e2 = Ui.text(act, "进入「好友」→ 添加好友并发起私聊", 14, Ui.accentText);
        e2.setPadding(0, Ui.dp(6), 0, Ui.dp(6));
        e2.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                act.select(2);
            }
        });
        c4.addView(e2);
        box.addView(c4);

        /* 页脚版本 */
        TextView foot = Ui.text(act, "轻聊 · 原生客户端", 11.5f, Ui.fg3);
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(0, Ui.dp(18), 0, 0);
        box.addView(foot);
    }
}
