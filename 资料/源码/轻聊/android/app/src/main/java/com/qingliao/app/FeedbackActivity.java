package com.qingliao.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.List;

/**
 * 反馈箱 / 举报（3.1.1 从零补建）。
 *
 * 普通用户：提交问题 / 建议 / 举报，查看官方回复与未读。
 * 官方（founder / master）：官方反馈中心 —— 举报只有「留 / 不留」两个处置 + 说明，
 * 问题 / 建议输入文字回复。
 *
 * 全部自绘，沿用 Ui / Dlg 的深蓝方角风格，不照搬任何外部代码。
 */
public class FeedbackActivity extends Activity {

    private Prefs prefs;
    private Store store;
    private Api api;
    private LinearLayout box;

    /** 从消息菜单举报进来时带的预填引用 */
    private String preTitle = "", preContent = "", preRefMsg = "", preRefRoom = "", preRefUser = "", preQuote = "";

    /** 官方反馈中心筛选：pending / handled / all */
    private String filter = "pending";
    private List<Api.Feedback> allData;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = new Prefs(this);
        store = new Store(this);
        Ui.init(this);
        prefs.applySkinColors();
        Ui.themeWindow(this);

        api = new Api(store.base().length() > 0 ? store.base() : Api.DEFAULT_BASE);
        api.setToken(store.token());

        Intent it = getIntent();
        if (it != null) {
            preTitle = it.getStringExtra("title");
            preContent = it.getStringExtra("content");
            preRefMsg = it.getStringExtra("refMsg");
            preRefRoom = it.getStringExtra("refRoom");
            preRefUser = it.getStringExtra("refUser");
            preQuote = it.getStringExtra("quote");
            if (preTitle == null) preTitle = "";
            if (preContent == null) preContent = "";
            if (preRefMsg == null) preRefMsg = "";
            if (preRefRoom == null) preRefRoom = "";
            if (preRefUser == null) preRefUser = "";
            if (preQuote == null) preQuote = "";
        }

        LinearLayout root = Ui.col(this);
        root.setBackgroundColor(Ui.bg);
        root.addView(topbar());

        ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        box = Ui.col(this);
        box.setPadding(0, Ui.dp(2), 0, Ui.dp(24));
        sv.addView(box, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(sv, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        // 从举报入口进来：直接弹出举报表单
        if (preRefMsg.length() > 0 || preQuote.length() > 0) {
            openSubmit("complaint");
        } else {
            load();
        }
    }

    private View topbar() {
        LinearLayout wrap = Ui.col(this);
        wrap.setBackgroundColor(Ui.topbar);
        LinearLayout row = Ui.row(this);
        row.setPadding(Ui.dp(6), 0, Ui.dp(12), 0);
        TextView back = Ui.iconBtn(this, "‹");
        back.setTextSize(26);
        back.setTextColor(Ui.topbarFg);
        back.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { finish(); }
        });
        row.addView(back);
        TextView t = Ui.bold(this, official() ? "官方反馈中心" : "反馈箱", 16.5f, Ui.topbarFg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.leftMargin = Ui.dp(2);
        row.addView(t, lp);
        wrap.addView(row, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(54)));
        View line = new View(this);
        line.setBackgroundColor(Ui.border);
        wrap.addView(line, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Ui.dp(0.7f))));
        return wrap;
    }

    private boolean official() {
        Api.User u = api.user;
        return u != null && (u.founder || u.master);
    }

    private void toast(final String s) {
        runOnUiThread(new Runnable() {
            public void run() { Ui.toast0(FeedbackActivity.this, s); }
        });
    }

    /* ---------------- 列表加载 ---------------- */

    private void load() {
        box.removeAllViews();
        box.addView(Ui.text(this, "加载中…", 14, Ui.fg3));
        new Thread(new Runnable() {
            public void run() {
                try {
                    final List<Api.Feedback> list = official() ? api.allFeedback() : api.myFeedback();
                    runOnUiThread(new Runnable() {
                        public void run() { render(list); }
                    });
                } catch (final Api.ApiException e) {
                    toast(e.getMessage());
                    runOnUiThread(new Runnable() {
                        public void run() {
                            box.removeAllViews();
                            box.addView(Ui.text(FeedbackActivity.this, e.getMessage(), 14, Ui.fg3));
                        }
                    });
                }
            }
        }).start();
    }

    private void render(List<Api.Feedback> list) {
        box.removeAllViews();
        allData = list;

        // 官方：筛选栏（未处理 / 已处理 / 全部）
        if (official()) {
            LinearLayout bar = Ui.row(this);
            bar.setPadding(Ui.dp(12), Ui.dp(8), Ui.dp(12), Ui.dp(2));
            String[] keys = { "pending", "handled", "all" };
            String[] names = { "未处理", "已处理", "全部" };
            for (int i = 0; i < keys.length; i++) {
                final String key = keys[i];
                TextView tab = "pending".equals(filter) && i == 0 || "handled".equals(filter) && i == 1 || "all".equals(filter) && i == 2
                        ? Ui.miniBtn(this, names[i]) : Ui.miniBtnGray(this, names[i]);
                tab.setOnClickListener(new View.OnClickListener() {
                    public void onClick(View v) { filter = key; render(allData); }
                });
                LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0,
                        ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                if (i > 0) tp.leftMargin = Ui.dp(6);
                bar.addView(tab, tp);
            }
            box.addView(bar);
            // 按筛选过滤
            if (!"all".equals(filter)) {
                List<Api.Feedback> filtered = new java.util.ArrayList<Api.Feedback>();
                for (Api.Feedback f : list) {
                    boolean open = "open".equals(f.status);
                    if ("pending".equals(filter) && open) filtered.add(f);
                    if ("handled".equals(filter) && !open) filtered.add(f);
                }
                list = filtered;
            }
        }

        // 顶部提交按钮（官方不用提交）
        if (!official()) {
            LinearLayout bar = Ui.row(this);
            bar.setPadding(Ui.dp(12), Ui.dp(8), Ui.dp(12), Ui.dp(4));
            TextView b1 = Ui.miniBtn(this, "提交问题");
            b1.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) { openSubmit("bug"); }
            });
            TextView b2 = Ui.miniBtn(this, "提出建议");
            b2.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) { openSubmit("idea"); }
            });
            TextView b3 = Ui.miniBtnGray(this, "举报内容");
            b3.setOnClickListener(new View.OnClickListener() {
                public void onClick(View v) { openSubmit("complaint"); }
            });
            LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(0,
                    ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            bar.addView(b1, bp);
            bar.addView(Ui.gapW(this, 6));
            bar.addView(b2, bp);
            bar.addView(Ui.gapW(this, 6));
            bar.addView(b3, bp);
            box.addView(bar);
        }

        if (list == null || list.size() == 0) {
            TextView emp = Ui.text(this,
                    official() ? "暂时没有任何反馈或举报。" : "你还没有提交过反馈。遇到问题、有好建议或发现违规内容？点上方按钮提交。",
                    13.5f, Ui.fg3);
            emp.setGravity(Gravity.CENTER);
            emp.setPadding(Ui.dp(24), Ui.dp(40), Ui.dp(24), Ui.dp(40));
            box.addView(emp);
            return;
        }

        for (Api.Feedback f : list) {
            box.addView(feedbackCard(f));
        }
    }

    private View feedbackCard(final Api.Feedback f) {
        LinearLayout card = Ui.card(this);
        card.setLayoutParams(Ui.cardLp());

        // 标题行 + 类型 / 状态徽章
        LinearLayout head = Ui.row(this);
        TextView title = Ui.bold(this, f.title.length() > 0 ? f.title : "未命名", 14, Ui.fg);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        head.addView(title, tp);
        head.addView(Ui.gapW(this, 6));
        head.addView(Ui.badge(this, typeName(f.type)));
        head.addView(Ui.gapW(this, 5));
        head.addView(Ui.badgeGray(this, "handled".equals(f.status) ? "已处理" : "待处理"));
        card.addView(head);

        // 元信息
        String meta = (official() && f.userName.length() > 0 ? f.userName + " · " : "") + time(f.createdAt);
        card.addView(Ui.gap(this, 5));
        card.addView(Ui.text(this, meta, 11.5f, Ui.fg3));

        // 被举报内容引用
        if (f.refQuote.length() > 0) {
            TextView q = Ui.text(this, (official() ? "被举报内容：" : "举报对象：") + f.refQuote, 12, Ui.fg2);
            q.setPadding(Ui.dp(8), Ui.dp(6), Ui.dp(8), Ui.dp(6));
            q.setBackgroundDrawable(Ui.rect(Ui.surface2, 3, Ui.border, 1));
            LinearLayout.LayoutParams qp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            qp.topMargin = Ui.dp(6);
            card.addView(q, qp);
        }

        // 正文
        TextView body = Ui.text(this, f.content, 13, Ui.fg2);
        body.setPadding(0, Ui.dp(6), 0, 0);
        card.addView(body);

        // 官方回复
        if (f.reply.length() > 0) {
            LinearLayout rep = Ui.col(this);
            rep.setPadding(Ui.dp(9), Ui.dp(8), Ui.dp(9), Ui.dp(8));
            rep.setBackgroundDrawable(Ui.rect(Ui.accentSoft, 4, Ui.accent, 1));
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rp.topMargin = Ui.dp(8);
            rep.setLayoutParams(rp);
            String label = "官方回复" + (f.decision.length() > 0
                    ? "（" + ("keep".equals(f.decision) ? "留" : "不留") + "）" : "");
            rep.addView(Ui.bold(this, label, 11.5f, Ui.accent));
            rep.addView(Ui.text(this, f.reply, 12.5f, Ui.fg));
            card.addView(rep);

            // 用户看到未读回复 → 标记已读
            if (!official() && !f.seen) {
                final String fid = f.id;
                new Thread(new Runnable() {
                    public void run() {
                        try { api.seenFeedback(fid); } catch (Exception ignored) { }
                    }
                }).start();
            }
        }

        // 官方处理区
        if (official() && "open".equals(f.status)) {
            final android.widget.EditText note = Ui.input(this, "处理说明 / 回复内容…");
            note.setSingleLine(false);
            note.setMinLines(2);
            LinearLayout.LayoutParams np = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            np.topMargin = Ui.dp(8);
            card.addView(note, np);

            LinearLayout acts = Ui.row(this);
            acts.setPadding(0, Ui.dp(8), 0, 0);
            final String fid = f.id;
            if ("complaint".equals(f.type)) {
                // 举报：只有「留」「不留」两个选项
                TextView keep = Ui.miniBtn(this, "留");
                keep.setOnClickListener(new View.OnClickListener() {
                    public void onClick(View v) { decide(fid, "keep", note); }
                });
                TextView remove = Ui.dangerBtn(this, "不留");
                remove.setOnClickListener(new View.OnClickListener() {
                    public void onClick(View v) { decide(fid, "remove", note); }
                });
                LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(0,
                        ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                acts.addView(keep, ap);
                acts.addView(Ui.gapW(this, 8));
                acts.addView(remove, ap);
            } else {
                // 问题 / 建议：文字回复
                TextView rep = Ui.miniBtn(this, "回复");
                rep.setOnClickListener(new View.OnClickListener() {
                    public void onClick(View v) { reply(fid, note); }
                });
                acts.addView(rep);
            }
            card.addView(acts);
        }

        return card;
    }

    /* ---------------- 提交表单 ---------------- */

    private void openSubmit(final String type) {
        final String label = "idea".equals(type) ? "建议" : "complaint".equals(type) ? "举报" : "问题";
        LinearLayout body = Ui.col(this);

        final android.widget.EditText title = Ui.input(this, "标题（一句话说明）");
        title.setText(preTitle.length() > 0 ? preTitle : "");
        body.addView(title);

        if (preQuote.length() > 0) {
            TextView q = Ui.text(this, "被举报内容：" + preQuote, 12, Ui.fg3);
            q.setPadding(0, Ui.dp(8), 0, 0);
            body.addView(q);
        }

        final android.widget.EditText content = Ui.input(this, "详细内容…");
        content.setSingleLine(false);
        content.setMinLines(3);
        content.setText(preContent.length() > 0 ? preContent : "");
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cp.topMargin = Ui.dp(8);
        body.addView(content, cp);

        Dlg.base(this, "提交" + label, body, "提交", new Dlg.OnOk() {
            public void run() {
                final String t = title.getText().toString().trim();
                final String c = content.getText().toString().trim();
                if (t.length() == 0) { toast("请填写标题"); return; }
                if (c.length() == 0) { toast("请填写内容"); return; }
                final String rm = preRefMsg, rr = preRefRoom, ru = preRefUser, rq = preQuote;
                final Dlg.Busy busy = Dlg.progress(FeedbackActivity.this, "提交中…");
                new Thread(new Runnable() {
                    public void run() {
                        try {
                            api.submitFeedback(type, t, c, rm, rr, ru, rq);
                            busy.dismiss();
                            toast(label + "已提交");
                            // 清掉预填，避免返回后重复
                            preRefMsg = ""; preQuote = ""; preTitle = ""; preContent = "";
                            load();
                        } catch (final Api.ApiException e) {
                            busy.dismiss();
                            toast(e.getMessage());
                        }
                    }
                }).start();
            }
        }, "取消");
    }

    /* ---------------- 官方处理 ---------------- */

    private void reply(final String id, final android.widget.EditText note) {
        final String text = note.getText().toString().trim();
        if (text.length() == 0) { toast("请填写回复内容"); return; }
        final Dlg.Busy busy = Dlg.progress(this, "提交中…");
        new Thread(new Runnable() {
            public void run() {
                try {
                    api.replyFeedback(id, text);
                    busy.dismiss();
                    toast("已回复");
                    load();
                } catch (final Api.ApiException e) {
                    busy.dismiss();
                    toast(e.getMessage());
                }
            }
        }).start();
    }

    private void decide(final String id, final String decision, final android.widget.EditText note) {
        final String text = note.getText().toString().trim();
        final Dlg.Busy busy = Dlg.progress(this, "处理中…");
        new Thread(new Runnable() {
            public void run() {
                try {
                    api.decideFeedback(id, decision, text);
                    busy.dismiss();
                    toast("keep".equals(decision) ? "已保留" : "已删除并通知举报人");
                    load();
                } catch (final Api.ApiException e) {
                    busy.dismiss();
                    toast(e.getMessage());
                }
            }
        }).start();
    }

    /* ---------------- 辅助 ---------------- */

    private static String typeName(String type) {
        if ("idea".equals(type)) return "建议";
        if ("complaint".equals(type)) return "举报";
        return "问题";
    }

    private static String time(long ts) {
        if (ts <= 0) return "";
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("MM-dd HH:mm");
        return f.format(new java.util.Date(ts));
    }
}
