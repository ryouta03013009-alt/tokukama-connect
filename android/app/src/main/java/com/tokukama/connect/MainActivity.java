package com.tokukama.connect;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.List;

/**
 * tokukama Connect Androidアプリ（WebViewラッパー）
 * 接続先サーバーURLは初回起動時・接続失敗時・右下の⚙ボタンから変更でき、
 * SharedPreferencesに永続化されます。デフォルトは https://tokukama.com です。
 */
public class MainActivity extends Activity {
    private static final String PREFS = "tokukama_connect";
    private static final String KEY_URL = "server_url";
    private static final String KEY_SETUP_DONE = "setup_done";
    private static final String KEY_ALLOW_HTTP = "allow_http";
    private static final String DEFAULT_URL = "https://tokukama.com";
    private static final int REQ_FILE = 1001;
    private static final int REQ_PERM = 1002;

    private WebView webView;
    private ProgressBar progress;
    private LinearLayout errorLayout;
    private TextView errorText;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;
    private SharedPreferences prefs;

    private String serverUrl() {
        return prefs.getString(KEY_URL, DEFAULT_URL);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#1e1f22"));

        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        FrameLayout.LayoutParams pp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(4));
        pp.gravity = Gravity.TOP;
        root.addView(progress, pp);

        // 接続エラー画面
        errorLayout = new LinearLayout(this);
        errorLayout.setOrientation(LinearLayout.VERTICAL);
        errorLayout.setGravity(Gravity.CENTER);
        errorLayout.setPadding(dp(32), dp(32), dp(32), dp(32));
        errorLayout.setBackgroundColor(Color.parseColor("#1e1f22"));
        errorLayout.setVisibility(View.GONE);
        TextView title = new TextView(this);
        title.setText("サーバーに接続できませんでした");
        title.setTextColor(Color.WHITE);
        title.setTextSize(20);
        title.setGravity(Gravity.CENTER);
        errorLayout.addView(title);
        errorText = new TextView(this);
        errorText.setTextColor(Color.parseColor("#b5bac1"));
        errorText.setGravity(Gravity.CENTER);
        errorText.setPadding(0, dp(16), 0, dp(24));
        errorLayout.addView(errorText);
        Button retry = new Button(this);
        retry.setText("再試行");
        retry.setOnClickListener(v -> { hideError(); loadServer(); });
        errorLayout.addView(retry);
        Button settings = new Button(this);
        settings.setText("サーバーURLを変更");
        settings.setOnClickListener(v -> showUrlSettings(false));
        errorLayout.addView(settings);
        root.addView(errorLayout, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 右下のURL設定ボタン
        Button gear = new Button(this);
        gear.setText("⚙");
        gear.setAlpha(0.55f);
        gear.setOnClickListener(v -> showUrlSettings(false));
        FrameLayout.LayoutParams gp = new FrameLayout.LayoutParams(dp(48), dp(48));
        gp.gravity = Gravity.BOTTOM | Gravity.END;
        gp.setMargins(0, 0, dp(10), dp(64));
        root.addView(gear, gp);

        setContentView(root);
        setupWebView();

        String deepLink = handleIntent(getIntent());
        if (!prefs.getBoolean(KEY_SETUP_DONE, false)) {
            // 初回起動: サーバーURL設定へ誘導
            showUrlSettings(true);
            if (deepLink != null) loadUrl(deepLink); else loadServer();
        } else if (deepLink != null) {
            loadUrl(deepLink);
        } else {
            loadServer();
        }
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density);
    }

    private void setupWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setUserAgentString(s.getUserAgentString() + " TokukamaConnect/1.0");
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    String serverHost = Uri.parse(serverUrl()).getHost();
                    if (uri.getHost() != null && uri.getHost().equals(serverHost)) {
                        return false; // 自サーバー内はWebViewで表示
                    }
                    // 外部リンクはブラウザで開く
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "リンクを開けませんでした", Toast.LENGTH_SHORT).show();
                    }
                    return true;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showError("接続先: " + serverUrl() + "\n\nサーバーが公開されているか、URLが正しいか確認してください。");
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                // SSLエラー時に無条件で続行しない
                handler.cancel();
                showError("SSL証明書のエラーが発生したため、接続を中止しました。\n接続先: " + serverUrl());
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setProgress(newProgress);
                progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    Toast.makeText(MainActivity.this, "ファイル選択を開けませんでした", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                // getUserMedia（マイク/カメラ）: Android権限を確認してから許可
                List<String> needed = new ArrayList<>();
                for (String res : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)
                            && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        needed.add(Manifest.permission.RECORD_AUDIO);
                    }
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)
                            && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        needed.add(Manifest.permission.CAMERA);
                    }
                }
                if (needed.isEmpty()) {
                    request.grant(request.getResources());
                } else {
                    pendingPermission = request;
                    requestPermissions(needed.toArray(new String[0]), REQ_PERM);
                }
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                try {
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    req.setMimeType(mimeType);
                    String cookies = CookieManager.getInstance().getCookie(url);
                    if (cookies != null) req.addRequestHeader("Cookie", cookies);
                    req.addRequestHeader("User-Agent", userAgent);
                    req.setTitle(URLUtil.guessFileName(url, contentDisposition, mimeType));
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                            URLUtil.guessFileName(url, contentDisposition, mimeType));
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "ダウンロードを開始しました", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "ダウンロードできませんでした", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private String handleIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return null;
        Uri data = intent.getData();
        String path = data.getPath();
        if ("tokukama".equals(data.getScheme())) {
            // tokukama://invite/CODE
            String code = path != null ? path.replace("/", "") : "";
            if (!code.isEmpty()) return serverUrl() + "/invite/" + code;
            return null;
        }
        if (path != null && path.startsWith("/invite/")) {
            return serverUrl() + path;
        }
        return null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String deepLink = handleIntent(intent);
        if (deepLink != null) loadUrl(deepLink);
    }

    private void loadServer() {
        loadUrl(serverUrl());
    }

    private void loadUrl(String url) {
        if (url.startsWith("http://") && !prefs.getBoolean(KEY_ALLOW_HTTP, false)) {
            new AlertDialog.Builder(this)
                    .setTitle("http接続の確認")
                    .setMessage("http接続は通信が暗号化されません。LAN内のテスト等、信頼できる場合のみ許可してください。\n\n" + url)
                    .setPositiveButton("許可して接続", (d, w) -> {
                        prefs.edit().putBoolean(KEY_ALLOW_HTTP, true).apply();
                        hideError();
                        webView.loadUrl(url);
                    })
                    .setNegativeButton("キャンセル", (d, w) -> showUrlSettings(false))
                    .show();
            return;
        }
        hideError();
        webView.loadUrl(url);
    }

    private void showError(String message) {
        errorText.setText(message);
        errorLayout.setVisibility(View.VISIBLE);
    }

    private void hideError() {
        errorLayout.setVisibility(View.GONE);
    }

    private void showUrlSettings(boolean firstLaunch) {
        EditText input = new EditText(this);
        input.setText(serverUrl());
        input.setHint("https://tokukama.com");
        input.setSingleLine(true);
        int pad = dp(20);
        input.setPadding(pad, pad, pad, pad);
        new AlertDialog.Builder(this)
                .setTitle(firstLaunch ? "サーバーURLの設定" : "サーバーURLを変更")
                .setMessage("接続先サーバーのURLを入力してください。公開URLが決まったらここで変更できます。")
                .setView(input)
                .setPositiveButton("保存して接続", (d, w) -> {
                    String url = input.getText().toString().trim();
                    if (url.isEmpty()) url = DEFAULT_URL;
                    if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
                    while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
                    prefs.edit().putString(KEY_URL, url).putBoolean(KEY_SETUP_DONE, true).apply();
                    loadUrl(url);
                })
                .setNegativeButton(firstLaunch ? "あとで" : "キャンセル", (d, w) -> {
                    prefs.edit().putBoolean(KEY_SETUP_DONE, true).apply();
                })
                .show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE && fileCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) results[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(results);
            fileCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERM && pendingPermission != null) {
            boolean allGranted = grantResults.length > 0;
            for (int r : grantResults) if (r != PackageManager.PERMISSION_GRANTED) allGranted = false;
            if (allGranted) pendingPermission.grant(pendingPermission.getResources());
            else pendingPermission.deny();
            pendingPermission = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (errorLayout.getVisibility() == View.VISIBLE) {
            hideError();
            return;
        }
        if (webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
