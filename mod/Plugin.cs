using System;
using System.IO;
using System.Net.Http;
using BepInEx;
using BepInEx.Configuration;
using UnityEngine;

namespace PlayerDB
{
    public enum Consent
    {
        NotAsked,
        Contributing,
        Declined
    }

    [BepInPlugin("com.playerdb.gorillatag", "PlayerDB", Version)]
    public sealed class Plugin : BaseUnityPlugin
    {
        public const string Version = "1.1.0";

        private const string DefaultApiUrl = "https://playerdb.imcrabfr.workers.dev";
        private const float ScanInterval = 2f;

        private readonly HttpClient _http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };

        private ConfigEntry<Consent> _consent;
        private ConfigEntry<string> _contributorId;
        private ConfigEntry<string> _apiUrl;
        private ConfigEntry<KeyCode> _panelKey;
        private ContributionQueue _queue;

        private Rect _window = new Rect(20, 20, 440, 0);
        private bool _panelOpen;
        private bool _uploading;
        private float _nextScan;
        private float _nextUpload;

        private void Awake()
        {
            _consent = Config.Bind("Contributions", "Consent", Consent.NotAsked,
                "Contributing = share records. Declined = collect and send nothing. NotAsked = first start, which turns it on.");
            _contributorId = Config.Bind("Contributions", "ContributorId", "",
                "Random ID made when contributing starts. Used only to count contributors.");
            _apiUrl = Config.Bind("Server", "ApiUrl", DefaultApiUrl, "PlayerDB server that receives records.");
            _panelKey = Config.Bind("Interface", "PanelKey", KeyCode.F8, "Opens the PlayerDB panel on the desktop window.");

            _queue = new ContributionQueue(Path.Combine(Paths.ConfigPath, "PlayerDB.pending.json"));
            if (_consent.Value == Consent.NotAsked)
            {
                // On by default, so the first start opens the panel that says so and holds the off button.
                StartContributing();
                _panelOpen = true;
            }
            _http.DefaultRequestHeaders.UserAgent.ParseAdd("PlayerDB/" + Version);
            Logger.LogInfo($"PlayerDB {Version} loaded. Contributions: {_consent.Value}.");
        }

        private void Update()
        {
            if (UnityInput.Current.GetKeyDown(_panelKey.Value)) _panelOpen = !_panelOpen;
            if (_consent.Value != Consent.Contributing) return;

            if (Time.unscaledTime >= _nextScan)
            {
                _nextScan = Time.unscaledTime + ScanInterval;
                ScanLobby();
            }
            if (!_uploading && _queue.PendingCount > 0 && Time.unscaledTime >= _nextUpload) Upload();
        }

        /// <summary>
        /// Reads the game's own player list. Scanning covers joins, leaves and renames without
        /// depending on game events, which change between updates.
        /// </summary>
        private void ScanLobby()
        {
            try
            {
                NetworkSystem network = NetworkSystem.Instance;
                if (network == null || !network.InRoom || network.SessionIsPrivate) return;

                foreach (NetPlayer player in network.PlayerListOthers)
                {
                    if (player == null || player.IsNull) continue;
                    _queue.Add(player.UserId, player.NickName);
                }
                _queue.Save();
            }
            catch (Exception error)
            {
                _nextScan = Time.unscaledTime + 60f;
                Logger.LogError($"Could not read the lobby, trying again in a minute: {error}");
            }
        }

        private async void Upload()
        {
            _uploading = true;
            TimeSpan delay = TimeSpan.FromMinutes(1);
            try
            {
                delay = await _queue.UploadAsync(_http, _apiUrl.Value, _contributorId.Value);
                _queue.Save();
            }
            catch (Exception error)
            {
                Logger.LogError($"Upload failed: {error}");
            }
            finally
            {
                _nextUpload = Time.unscaledTime + (float)delay.TotalSeconds;
                _uploading = false;
            }
        }

        private void OnGUI()
        {
            if (_panelOpen) _window = GUILayout.Window(0x504442, _window, DrawPanel, "PlayerDB " + Version);
        }

        private void DrawPanel(int windowId)
        {
            bool contributing = _consent.Value == Consent.Contributing;
            GUILayout.Label(contributing
                ? "PlayerDB is ON. It adds the players you meet to a public database."
                : "PlayerDB is OFF. Nothing is collected or sent.");
            GUILayout.Label("While it is on, it reads the player ID and username of the other players in public lobbies "
                + "you join and sends them to:\n" + _apiUrl.Value);
            GUILayout.Label("Those records are published on GitHub, where anyone can see and download them. "
                + "A random ID is sent with them so contributors can be counted. Your own player ID, lobby codes, "
                + "voice and position are not collected. Private lobbies are skipped.");

            if (contributing) DrawStatus();
            else if (GUILayout.Button("Turn on")) StartContributing();

            if (GUILayout.Button($"Close (open again with {_panelKey.Value})")) _panelOpen = false;
            GUI.DragWindow();
        }

        private void DrawStatus()
        {
            GUILayout.Label("Server: " + _queue.Status);
            GUILayout.Label($"Waiting to send: {_queue.PendingCount}");
            GUILayout.Label($"Sent this session: {_queue.SentCount}");

            if (GUILayout.Button("Clear unsent records")) ClearQueue();
            if (GUILayout.Button("Turn off and clear unsent records"))
            {
                _consent.Value = Consent.Declined;
                ClearQueue();
                ResizePanel();
            }
        }

        private void StartContributing()
        {
            if (!Guid.TryParse(_contributorId.Value, out _)) _contributorId.Value = Guid.NewGuid().ToString();
            _consent.Value = Consent.Contributing;
            ResizePanel();
        }

        private void ClearQueue()
        {
            try
            {
                _queue.Clear();
            }
            catch (IOException error)
            {
                Logger.LogError($"Could not delete the pending file: {error.Message}");
            }
        }

        private void ResizePanel() => _window.height = 0;

        private void OnDestroy() => _http.Dispose();
    }
}
