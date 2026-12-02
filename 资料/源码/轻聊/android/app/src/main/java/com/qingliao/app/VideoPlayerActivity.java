package com.qingliao.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.VideoView;

import java.util.HashMap;
import java.util.Map;

import tv.danmaku.ijk.media.player.IMediaPlayer;
import tv.danmaku.ijk.media.player.IjkMediaPlayer;

/**
 * 视频播放页。
 *
 * 参考哔哩终端的思路：内置 ijkplayer（自带 FFmpeg 解码），不依赖设备系统解码器，
 * 因此 Android 5.x 等老机器也能播 MKV / HEVC / FLV / AV1 这些系统 VideoView 播不了的格式。
 * 老设备或 so 加载失败时自动退回系统 VideoView，保证不会「点了没反应」。
 */
public class VideoPlayerActivity extends Activity {

    public static final String EXTRA_URL = "url";
    public static final String EXTRA_NAME = "name";

    private String url = "";
    private String name = "";
    private IjkMediaPlayer player;
    private VideoView fallback;
    private SurfaceView surface;
    private SeekBar seek;
    private TextView time;
    private ImageButton playBtn;
    private final Handler handler = new Handler();
    private boolean prepared = false;
    private boolean ijkBroken = false;

    private final Runnable ticker = new Runnable() {
        public void run() {
            try {
                int pos = 0, dur = 0;
                if (player != null && prepared) {
                    pos = (int) player.getCurrentPosition();
                    dur = (int) player.getDuration();
                } else if (fallback != null && fallback.isPlaying()) {
                    pos = fallback.getCurrentPosition();
                    dur = fallback.getDuration();
                }
                if (dur > 0) {
                    seek.setMax(dur);
                    seek.setProgress(pos);
                    time.setText(mmss(pos) + " / " + mmss(dur));
                }
            } catch (Throwable ignored) { }
            handler.postDelayed(this, 500);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Ui.init(this);
        Ui.themeWindow(this);
        url = getIntent().getStringExtra(EXTRA_URL);
        name = getIntent().getStringExtra(EXTRA_NAME);
        if (name == null || name.length() == 0) name = "视频";
        if (url == null || url.length() == 0) {
            Toast.makeText(this, "视频地址无效", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.BLACK);

        LinearLayout top = Ui.row(this);
        top.setBackgroundColor(Ui.topbar);
        top.setPadding(Ui.dp(8), Ui.dp(6), Ui.dp(8), Ui.dp(6));
        TextView title = Ui.text(this, name, 15f, Ui.topbarFg);
        title.setSingleLine(true);
        title.setEllipsize(android.text.TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams tp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        title.setLayoutParams(tp);
        ImageButton close = new ImageButton(this);
        close.setImageResource(android.R.drawable.ic_menu_close_clear_cancel);
        close.setBackgroundColor(Color.TRANSPARENT);
        close.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { finish(); }
        });
        top.addView(title);
        top.addView(close);
        root.addView(top, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 画面区域：ijkplayer 优先，失败时换成系统 VideoView
        LinearLayout stage = new LinearLayout(this);
        stage.setGravity(Gravity.CENTER);
        stage.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        surface = new SurfaceView(this);
        stage.addView(surface, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(stage);

        LinearLayout bottom = Ui.row(this);
        bottom.setBackgroundColor(Ui.surface);
        bottom.setPadding(Ui.dp(10), Ui.dp(8), Ui.dp(10), Ui.dp(8));
        playBtn = new ImageButton(this);
        playBtn.setImageResource(android.R.drawable.ic_media_play);
        playBtn.setBackgroundColor(Color.TRANSPARENT);
        playBtn.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { togglePlay(); }
        });
        seek = new SeekBar(this);
        seek.setLayoutParams(new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            public void onProgressChanged(SeekBar s, int p, boolean byUser) { }
            public void onStartTrackingTouch(SeekBar s) { }
            public void onStopTrackingTouch(SeekBar s) {
                try {
                    if (player != null && prepared) player.seekTo(s.getProgress());
                    else if (fallback != null) fallback.seekTo(s.getProgress());
                } catch (Throwable ignored) { }
            }
        });
        time = Ui.text(this, "00:00 / 00:00", 12f, Ui.fg3);
        bottom.addView(playBtn);
        bottom.addView(seek);
        bottom.addView(time);
        root.addView(bottom, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        setContentView(root);
        startIjk();
        handler.post(ticker);
    }

    /** 用自带解码器打开；任何异常都退回系统播放器 */
    private void startIjk() {
        try {
            IjkMediaPlayer.loadLibrariesOnce(null);
            IjkMediaPlayer.native_profileBegin("libijkplayer.so");
            player = new IjkMediaPlayer();
            // 兼容老机器：软件解码 + 关掉 OpenSLES，避免部分设备的 AudioTrack 崩溃
            player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "mediacodec", 0L);
            player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "opensles", 0L);
            player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "framedrop", 1L);
            player.setOption(IjkMediaPlayer.OPT_CATEGORY_PLAYER, "packet-buffering", 1L);
            player.setOption(IjkMediaPlayer.OPT_CATEGORY_FORMAT, "protocol_whitelist",
                    "async,cache,crypto,file,http,https,ijkhttphook,ijkinject,ijklivehook," +
                            "ijklongurl,ijksegment,ijktcphook,pipe,rtp,tcp,tls,udp,ijkurlhook,data");
            Map<String, String> headers = new HashMap<String, String>();
            Store store = new Store(this);
            Api api = new Api(store.base().length() > 0 ? store.base() : Api.DEFAULT_BASE);
            api.setToken(store.token());
            if (api.token().length() > 0) headers.put("x-token", api.token());
            String ck = api.cookieHeader();
            if (ck.length() > 0) headers.put("Cookie", ck);
            player.setDataSource(url, headers);
            surface.getHolder().addCallback(new SurfaceHolder.Callback() {
                public void surfaceCreated(SurfaceHolder h) {
                    if (player != null) player.setSurface(h.getSurface());
                }
                public void surfaceChanged(SurfaceHolder h, int f, int w, int ht) { }
                public void surfaceDestroyed(SurfaceHolder h) {
                    if (player != null) player.setSurface(null);
                }
            });
            player.setOnPreparedListener(new IMediaPlayer.OnPreparedListener() {
                public void onPrepared(IMediaPlayer mp) {
                    prepared = true;
                    playBtn.setImageResource(android.R.drawable.ic_media_pause);
                    try { mp.start(); } catch (Throwable ignored) { }
                }
            });
            player.setOnCompletionListener(new IMediaPlayer.OnCompletionListener() {
                public void onCompletion(IMediaPlayer mp) {
                    playBtn.setImageResource(android.R.drawable.ic_media_play);
                }
            });
            player.setOnErrorListener(new IMediaPlayer.OnErrorListener() {
                public boolean onError(IMediaPlayer mp, int what, int extra) {
                    useSystemPlayer();
                    return true;
                }
            });
            player.prepareAsync();
        } catch (Throwable e) {
            useSystemPlayer();
        }
    }

    /** 系统解码器兜底：能播 mp4/h264 的设备照样能看 */
    private void useSystemPlayer() {
        if (ijkBroken) return;
        ijkBroken = true;
        try {
            if (player != null) { player.release(); player = null; }
        } catch (Throwable ignored) { }
        prepared = false;
        surface.setVisibility(View.GONE);
        fallback = new VideoView(this);
        fallback.setVideoURI(Uri.parse(url));
        MediaController mc = new MediaController(this);
        mc.setAnchorView(fallback);
        fallback.setMediaController(mc);
        ((ViewGroup) surface.getParent()).addView(fallback, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        fallback.setOnPreparedListener(new android.media.MediaPlayer.OnPreparedListener() {
            public void onPrepared(android.media.MediaPlayer mp) {
                playBtn.setImageResource(android.R.drawable.ic_media_pause);
                fallback.start();
            }
        });
        fallback.setOnErrorListener(new android.media.MediaPlayer.OnErrorListener() {
            public boolean onError(android.media.MediaPlayer mp, int what, int extra) {
                Toast.makeText(VideoPlayerActivity.this, "本机无法解码该视频，可下载后用其他播放器打开",
                        Toast.LENGTH_LONG).show();
                return true;
            }
        });
    }

    private void togglePlay() {
        try {
            if (player != null && prepared) {
                if (player.isPlaying()) {
                    player.pause();
                    playBtn.setImageResource(android.R.drawable.ic_media_play);
                } else {
                    player.start();
                    playBtn.setImageResource(android.R.drawable.ic_media_pause);
                }
            } else if (fallback != null) {
                if (fallback.isPlaying()) {
                    fallback.pause();
                    playBtn.setImageResource(android.R.drawable.ic_media_play);
                } else {
                    fallback.start();
                    playBtn.setImageResource(android.R.drawable.ic_media_pause);
                }
            }
        } catch (Throwable ignored) { }
    }

    private static String mmss(int ms) {
        int s = Math.max(0, ms / 1000);
        return String.format("%02d:%02d", s / 60, s % 60);
    }

    @Override
    protected void onPause() {
        super.onPause();
        try {
            if (player != null && player.isPlaying()) player.pause();
            if (fallback != null && fallback.isPlaying()) fallback.pause();
        } catch (Throwable ignored) { }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(ticker);
        try {
            if (player != null) { player.stop(); player.release(); player = null; }
            if (fallback != null) { fallback.stopPlayback(); fallback = null; }
            if (!ijkBroken) IjkMediaPlayer.native_profileEnd();
        } catch (Throwable ignored) { }
        super.onDestroy();
    }
}
