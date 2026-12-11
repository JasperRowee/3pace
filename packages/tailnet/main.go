package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/tsnet"
)

type statusEvent struct {
	Event          string `json:"event"`
	AuthURL        string `json:"authUrl,omitempty"`
	TailscaleIP    string `json:"tailscaleIp,omitempty"`
	DNSName        string `json:"dnsName,omitempty"`
	URL            string `json:"url,omitempty"`
	Message        string `json:"message,omitempty"`
	ForwardedPorts []int  `json:"forwardedPorts,omitempty"`
}

var emitMu sync.Mutex

func emitEvent(ev statusEvent) {
	emitMu.Lock()
	defer emitMu.Unlock()
	b, err := json.Marshal(ev)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintln(os.Stdout, string(b))
}

func expandHome(p string) string {
	if p == "" {
		return p
	}
	if p == "~" || strings.HasPrefix(p, "~/") {
		home, err := os.UserHomeDir()
		if err == nil && home != "" {
			if p == "~" {
				return home
			}
			return filepath.Join(home, p[2:])
		}
	}
	return p
}

func defaultStateDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ".3pace/tailnet"
	}
	return filepath.Join(home, ".3pace", "tailnet")
}

func pollStatus(ctx context.Context, lc *local.Client, port int, getForwardedPorts func() []int) {
	ticker := time.NewTicker(1 * time.Second)
	defer ticker.Stop()

	var lastKey string
	check := func() {
		reqCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		st, err := lc.Status(reqCtx)
		cancel()
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			return
		}
		if st == nil {
			return
		}

		if authURL := strings.TrimSpace(st.AuthURL); authURL != "" {
			key := "needs_login|" + authURL
			if key != lastKey {
				lastKey = key
				emitEvent(statusEvent{
					Event:   "needs_login",
					AuthURL: authURL,
				})
			}
			return
		}

		if st.BackendState == "Running" && st.Self != nil {
			var ipv4 string
			for _, ip := range st.Self.TailscaleIPs {
				if ip.Is4() {
					ipv4 = ip.String()
					break
				}
			}
			dnsName := strings.TrimSuffix(strings.TrimSpace(st.Self.DNSName), ".")
			var accessURL string
			if ipv4 != "" {
				accessURL = fmt.Sprintf("http://%s:%d", ipv4, port)
			} else if dnsName != "" {
				accessURL = fmt.Sprintf("http://%s:%d", dnsName, port)
			}
			if accessURL != "" {
				if !st.Self.Online {
					key := "degraded|" + accessURL
					if key != lastKey {
						lastKey = key
						emitEvent(statusEvent{
							Event:       "starting",
							TailscaleIP: ipv4,
							DNSName:     dnsName,
							URL:         accessURL,
							Message:     "tailnet reconnecting after network change",
						})
					}
					return
				}
				ports := getForwardedPorts()
				portParts := make([]string, 0, len(ports))
				for _, p := range ports {
					portParts = append(portParts, strconv.Itoa(p))
				}
				key := fmt.Sprintf("connected|%s|%s|%s|%s", ipv4, dnsName, accessURL, strings.Join(portParts, ","))
				if key != lastKey {
					lastKey = key
					emitEvent(statusEvent{
						Event:          "connected",
						TailscaleIP:    ipv4,
						DNSName:        dnsName,
						URL:            accessURL,
						ForwardedPorts: ports,
					})
				}
			}
		}
	}

	check()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			check()
		}
	}
}

type whoIsCacheEntry struct {
	login     string
	expiresAt time.Time
}

type whoIsCache struct {
	mu      sync.RWMutex
	entries map[string]whoIsCacheEntry
	ttl     time.Duration
}

func newWhoIsCache(ttl time.Duration) *whoIsCache {
	return &whoIsCache{
		entries: make(map[string]whoIsCacheEntry),
		ttl:     ttl,
	}
}

func (c *whoIsCache) get(key string, now time.Time) (string, bool) {
	c.mu.RLock()
	entry, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok || now.After(entry.expiresAt) {
		return "", false
	}
	return entry.login, true
}

func (c *whoIsCache) set(key string, login string, now time.Time) {
	c.mu.Lock()
	if len(c.entries) > 1024 {
		for k, v := range c.entries {
			if now.After(v.expiresAt) {
				delete(c.entries, k)
			}
		}
	}
	c.entries[key] = whoIsCacheEntry{
		login:     login,
		expiresAt: now.Add(c.ttl),
	}
	c.mu.Unlock()
}

func remoteAddrIP(remoteAddr string) string {
	if h, _, err := net.SplitHostPort(remoteAddr); err == nil && h != "" {
		return h
	}
	return strings.TrimSpace(remoteAddr)
}

func buildReverseProxy(targetURL *url.URL, lc *local.Client) *httputil.ReverseProxy {
	cache := newWhoIsCache(60 * time.Second)
	transport := &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:          64,
		IdleConnTimeout:       30 * time.Second,
		ExpectContinueTimeout: 2 * time.Second,
	}
	return &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(targetURL)
			pr.SetXForwarded()

			// Ensure X-Forwarded-For is always present so 3pace Bearer auth middleware
			// recognizes every Tailnet request as external/remote.
			if strings.TrimSpace(pr.Out.Header.Get("X-Forwarded-For")) == "" {
				host := remoteAddrIP(pr.In.RemoteAddr)
				if host == "" {
					host = "tailscale"
				}
				pr.Out.Header.Set("X-Forwarded-For", host)
			}

			// Inject Tailscale-User-Login from LocalClient.WhoIs with a 60s TTL cache keyed by remote IP.
			if lc != nil && pr.In.RemoteAddr != "" {
				cacheKey := remoteAddrIP(pr.In.RemoteAddr)
				now := time.Now()
				if cachedLogin, ok := cache.get(cacheKey, now); ok {
					if cachedLogin != "" {
						pr.Out.Header.Set("Tailscale-User-Login", cachedLogin)
					}
				} else {
					whoCtx, cancel := context.WithTimeout(pr.In.Context(), 500*time.Millisecond)
					who, err := lc.WhoIs(whoCtx, pr.In.RemoteAddr)
					cancel()
					if err == nil {
						login := ""
						if who != nil && who.UserProfile != nil {
							login = strings.TrimSpace(who.UserProfile.LoginName)
						}
						cache.set(cacheKey, login, now)
						if login != "" {
							pr.Out.Header.Set("Tailscale-User-Login", login)
						}
					}
				}
			}
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if errors.Is(err, context.Canceled) {
				return
			}
			transport.CloseIdleConnections()
			http.Error(w, "3pace upstream unavailable", http.StatusBadGateway)
		},
	}
}

type extraForwardSpec struct {
	port      int
	targetURL *url.URL
}

type extraForwardFlags []string

func (f *extraForwardFlags) String() string {
	return strings.Join(*f, ",")
}

func (f *extraForwardFlags) Set(value string) error {
	trimmed := strings.TrimSpace(value)
	if trimmed != "" {
		*f = append(*f, trimmed)
	}
	return nil
}

func parseExtraForwards(rawList []string, primaryPort int) ([]extraForwardSpec, error) {
	seen := map[int]bool{primaryPort: true}
	var specs []extraForwardSpec
	for _, raw := range rawList {
		idx := strings.Index(raw, "=")
		if idx <= 0 || idx == len(raw)-1 {
			return nil, fmt.Errorf("invalid extra-forward %q (expected port=http://host:port)", raw)
		}
		portStr := strings.TrimSpace(raw[:idx])
		targetStr := strings.TrimSpace(raw[idx+1:])
		p, err := strconv.Atoi(portStr)
		if err != nil || p <= 0 || p > 65535 {
			return nil, fmt.Errorf("invalid extra-forward port %q", portStr)
		}
		if seen[p] {
			continue
		}
		u, err := url.Parse(targetStr)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return nil, fmt.Errorf("invalid extra-forward target URL %q", targetStr)
		}
		seen[p] = true
		specs = append(specs, extraForwardSpec{port: p, targetURL: u})
	}
	return specs, nil
}

func main() {
	stateDirFlag := flag.String("state-dir", defaultStateDir(), "Directory to store embedded Tailscale state")
	hostnameFlag := flag.String("hostname", "3pace", "Tailscale MagicDNS hostname")
	targetFlag := flag.String("target", "http://127.0.0.1:19300", "Local 3pace HTTP target URL")
	portFlag := flag.Int("port", 19300, "TCP port to listen on inside Tailnet")
	var extraForwards extraForwardFlags
	flag.Var(&extraForwards, "extra-forward", "Additional Tailnet TCP forward in port=http://127.0.0.1:port format (repeatable)")
	flag.Parse()

	stateDir := expandHome(strings.TrimSpace(*stateDirFlag))
	hostname := strings.TrimSpace(*hostnameFlag)
	if hostname == "" {
		hostname = "3pace"
	}
	port := *portFlag
	if port <= 0 || port > 65535 {
		emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("invalid port: %d", port)})
		os.Exit(1)
	}

	targetURL, err := url.Parse(strings.TrimSpace(*targetFlag))
	if err != nil || targetURL.Scheme == "" || targetURL.Host == "" {
		emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("invalid target URL: %q", *targetFlag)})
		os.Exit(1)
	}

	parsedExtraForwards, err := parseExtraForwards(extraForwards, port)
	if err != nil {
		emitEvent(statusEvent{Event: "error", Message: err.Error()})
		os.Exit(1)
	}

	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("failed to create state dir: %v", err)})
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	emitEvent(statusEvent{Event: "starting"})

	srv := &tsnet.Server{
		Dir:      stateDir,
		Hostname: hostname,
		Logf:     func(string, ...any) {},
	}
	if err := srv.Start(); err != nil {
		emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("tsnet start failed: %v", err)})
		os.Exit(1)
	}
	defer srv.Close()

	lc, err := srv.LocalClient()
	if err != nil {
		emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("tsnet local client failed: %v", err)})
		os.Exit(1)
	}

	var portsMu sync.Mutex
	forwardedPorts := []int{port}
	getForwardedPorts := func() []int {
		portsMu.Lock()
		defer portsMu.Unlock()
		out := make([]int, len(forwardedPorts))
		copy(out, forwardedPorts)
		return out
	}

	go pollStatus(ctx, lc, port, getForwardedPorts)

	ln, err := srv.Listen("tcp", fmt.Sprintf(":%d", port))
	if err != nil {
		emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("tsnet listen failed: %v", err)})
		os.Exit(1)
	}

	proxy := buildReverseProxy(targetURL, lc)
	httpServer := &http.Server{
		Handler:           proxy,
		ReadHeaderTimeout: 30 * time.Second,
	}

	type extraServerEntry struct {
		ln  net.Listener
		srv *http.Server
	}
	var extraEntries []extraServerEntry
	for _, ef := range parsedExtraForwards {
		extraLn, extraErr := srv.Listen("tcp", fmt.Sprintf(":%d", ef.port))
		if extraErr != nil {
			continue
		}
		portsMu.Lock()
		forwardedPorts = append(forwardedPorts, ef.port)
		portsMu.Unlock()
		extraProxy := buildReverseProxy(ef.targetURL, lc)
		extraHttpSrv := &http.Server{
			Handler:           extraProxy,
			ReadHeaderTimeout: 30 * time.Second,
		}
		extraEntries = append(extraEntries, extraServerEntry{ln: extraLn, srv: extraHttpSrv})
		go func(l net.Listener, s *http.Server) {
			_ = s.Serve(l)
		}(extraLn, extraHttpSrv)
	}

	serveErrCh := make(chan error, 1)
	go func() {
		if err := httpServer.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErrCh <- err
		}
		close(serveErrCh)
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = httpServer.Shutdown(shutdownCtx)
		for _, entry := range extraEntries {
			_ = entry.srv.Shutdown(shutdownCtx)
			_ = entry.ln.Close()
		}
		cancel()
		_ = ln.Close()
		_ = srv.Close()
	case err := <-serveErrCh:
		for _, entry := range extraEntries {
			_ = entry.srv.Close()
			_ = entry.ln.Close()
		}
		if err != nil {
			emitEvent(statusEvent{Event: "error", Message: fmt.Sprintf("http serve failed: %v", err)})
			_ = srv.Close()
			os.Exit(1)
		}
	}
}
