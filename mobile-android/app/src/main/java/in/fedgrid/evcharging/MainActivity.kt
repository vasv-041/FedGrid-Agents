package `in`.fedgrid.evcharging

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var swipeRefresh: SwipeRefreshLayout
    private lateinit var errorView: LinearLayout
    private lateinit var appUrl: String
    private lateinit var allowedHost: String

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        appUrl = getString(R.string.fedgrid_app_url)
        allowedHost = Uri.parse(appUrl).host.orEmpty()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.fedgrid_canvas))
        }

        swipeRefresh = SwipeRefreshLayout(this).apply {
            setColorSchemeColors(ContextCompat.getColor(this@MainActivity, R.color.fedgrid_green))
        }

        webView = WebView(this).apply {
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                cacheMode = WebSettings.LOAD_DEFAULT
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                allowFileAccess = false
                allowContentAccess = false
                setSupportZoom(false)
                userAgentString = "$userAgentString FedGridAndroid/1.0.0"
            }

            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                    val uri = request?.url ?: return false
                    if (uri.scheme == "https" && uri.host == allowedHost) {
                        return false
                    }
                    // Open external links outside the FedGrid domain in the system browser
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                    swipeRefresh.isRefreshing = false
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?
                ) {
                    if (request?.isForMainFrame == true) {
                        swipeRefresh.isRefreshing = false
                        showOfflineState(true)
                    }
                }
            }
        }

        errorView = buildOfflineView()

        swipeRefresh.addView(webView)
        swipeRefresh.setOnRefreshListener {
            showOfflineState(false)
            webView.reload()
        }

        root.addView(
            errorView,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.MATCH_PARENT
            )
        )
        root.addView(
            swipeRefresh,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(root)
        showOfflineState(false)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        if (savedInstanceState == null) {
            webView.loadUrl(appUrl)
        } else {
            webView.restoreState(savedInstanceState)
        }
    }

    private fun buildOfflineView(): LinearLayout {
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(64, 64, 64, 64)
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.fedgrid_canvas))

            val title = TextView(this@MainActivity).apply {
                text = getString(R.string.offline_title)
                textSize = 20f
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.fedgrid_ink))
                gravity = Gravity.CENTER
            }
            val message = TextView(this@MainActivity).apply {
                text = getString(R.string.offline_message)
                textSize = 14f
                setPadding(0, 16, 0, 40)
                setTextColor(ContextCompat.getColor(this@MainActivity, R.color.fedgrid_muted))
                gravity = Gravity.CENTER
            }
            val retry = Button(this@MainActivity).apply {
                text = getString(R.string.retry_button)
                setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.fedgrid_green))
                setTextColor(ContextCompat.getColor(this@MainActivity, android.R.color.white))
                setOnClickListener {
                    showOfflineState(false)
                    webView.loadUrl(appUrl)
                }
            }

            addView(title)
            addView(message)
            addView(retry)
        }
    }

    private fun showOfflineState(offline: Boolean) {
        errorView.visibility = if (offline) View.VISIBLE else View.GONE
        swipeRefresh.visibility = if (offline) View.GONE else View.VISIBLE
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }
}
