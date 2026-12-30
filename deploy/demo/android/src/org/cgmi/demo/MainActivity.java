package org.cgmi.demo;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The CGMI web app in a full-screen window, for trying the demo on a phone. The demo's address changes, so the app asks for it. */
public class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final Pattern ADDRESS = Pattern.compile("(https?://)?([A-Za-z0-9.-]+)(:[0-9]{1,5})?");
    private WebView web;
    private View setup;
    private TextView message;
    private EditText field;
    private ValueCallback<Uri[]> waitingForFile;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout root = new FrameLayout(this);
        web = makeWeb();
        setup = makeSetup();
        root.addView(web);
        root.addView(setup);
        setContentView(root);
        String saved = saved();
        if (saved.isEmpty()) ask("Paste the demo address from the laptop."); else open(saved);
    }

    private String saved() { return getPreferences(MODE_PRIVATE).getString("address", ""); }

    /** Only the server's address is kept. https is required, except for localhost, which goes through the USB cable. */
    static String clean(String typed) {
        Matcher m = ADDRESS.matcher(typed.trim());
        int from = Math.max(0, typed.trim().indexOf("http"));
        if (!m.find(from)) return null;
        String host = m.group(2).toLowerCase(), port = m.group(3) == null ? "" : m.group(3);
        if (host.equals("localhost")) return "http://localhost" + port;
        return host.contains(".") && !"http://".equals(m.group(1)) ? "https://" + host + port : null;
    }

    private void open(String address) {
        setup.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(address + "/admin/cgmi");
    }

    private void ask(String why) {
        message.setText(why);
        if (field.getText().length() == 0) field.setText(saved());
        web.setVisibility(View.GONE);
        setup.setVisibility(View.VISIBLE);
    }

    private WebView makeWeb() {
        WebView w = new WebView(this);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri to = Uri.parse(url);
                if ((to.getScheme() + "://" + to.getAuthority()).equals(saved())) return false;
                outside(to);
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) ask("Could not reach the demo. Check the connection and try again. If the link has ended, paste the new one.");
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse answer) {
                if (request.isForMainFrame() && answer.getStatusCode() >= 400) ask("This link does not lead to the demo any more. Paste the new one from the laptop.");
            }
        });
        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (waitingForFile != null) waitingForFile.onReceiveValue(null);
                waitingForFile = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try {
                    startActivityForResult(pick, PICK_FILE);
                    return true;
                } catch (ActivityNotFoundException e) {
                    waitingForFile = null;
                    return false;
                }
            }
        });
        w.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String agent, String disposition, String type, long length) { say("Downloads do not work in this test app. Use a computer."); }
        });
        return w;
    }

    private void outside(Uri to) {
        String scheme = String.valueOf(to.getScheme());
        if (!scheme.equals("https") && !scheme.equals("tel") && !scheme.equals("mailto")) return;
        try {
            startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, to));
        } catch (ActivityNotFoundException e) {
            say("This phone has no app to open that.");
        }
    }

    private View makeSetup() {
        int pad = dp(24);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        box.setPadding(pad, dp(56), pad, pad);
        ImageView icon = new ImageView(this);
        icon.setImageResource(R.mipmap.icon);
        box.addView(icon, new LinearLayout.LayoutParams(dp(96), dp(96)));
        TextView title = new TextView(this);
        title.setText("CGMI Demo");
        title.setTextSize(26);
        title.setTextColor(Color.rgb(7, 64, 42));
        title.setPadding(0, dp(16), 0, dp(8));
        box.addView(title);
        message = new TextView(this);
        message.setTextSize(16);
        message.setGravity(Gravity.CENTER);
        message.setPadding(0, 0, 0, dp(16));
        box.addView(message);
        field = new EditText(this);
        field.setHint("https://...");
        field.setSingleLine(true);
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        box.addView(field, wide(dp(56)));
        box.addView(button("Paste", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                ClipData copied = ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).getPrimaryClip();
                if (copied != null && copied.getItemCount() > 0) field.setText(copied.getItemAt(0).coerceToText(MainActivity.this).toString().trim());
            }
        }), wide(dp(56)));
        box.addView(button("Open", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String address = clean(field.getText().toString());
                if (address == null) { message.setText("That is not a demo address. It starts with https://"); return; }
                getPreferences(MODE_PRIVATE).edit().putString("address", address).apply();
                field.setText("");
                open(address);
            }
        }), wide(dp(56)));
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.WHITE);
        scroll.addView(box);
        return scroll;
    }

    private Button button(String label, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(18);
        b.setOnClickListener(action);
        return b;
    }

    private LinearLayout.LayoutParams wide(int height) { return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height); }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private void say(String words) { Toast.makeText(this, words, Toast.LENGTH_LONG).show(); }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request != PICK_FILE || waitingForFile == null) return;
        waitingForFile.onReceiveValue(result == RESULT_OK && data != null && data.getData() != null ? new Uri[] { data.getData() } : null);
        waitingForFile = null;
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    public void onBackPressed() {
        if (web.getVisibility() == View.VISIBLE && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
