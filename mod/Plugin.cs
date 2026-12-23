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
        public const string Version = "1.2.0";

        private const string PlayerDbServer = "https://playerdb.cmods.lol";
        private const float SecondsBetweenLobbyChecks = 2f;

        private readonly HttpClient _http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };

        private ConfigEntry<Consent> _consent;
        private ConfigEntry<string> _contributorId;
        private ConfigEntry<string> _server;
        private ConfigEntry<KeyCode> _windowKey;
        private LobbyOutbox _outbox;

        private Rect _window = new Rect(20, 20, 440, 0);
        private bool _windowOpen;
        private bool _sending;
        private float _nextLobbyCheck;
        private float _nextSend;

        private void Awake()
        {
            _consent = Config.Bind("Contributions", "Consent", Consent.NotAsked,
                "Contributing = share records. Declined = collect and send nothing. NotAsked = first start, which turns it on.");
            _contributorId = Config.Bind("Contributions", "ContributorId", "",
                "Random ID made when contributing starts. Used only to count contributors.");
            _server = Config.Bind("Server", "ApiUrl", PlayerDbServer, "PlayerDB server that receives records.");
            _windowKey = Config.Bind("Interface", "PanelKey", KeyCode.F8, "Opens the PlayerDB panel on the desktop window.");

            _outbox = new LobbyOutbox(Path.Combine(Paths.ConfigPath, "PlayerDB.pending.json"));
            if (_consent.Value == Consent.NotAsked)
            {
                TurnOn();
                _windowOpen = true;
            }
            _http.DefaultRequestHeaders.UserAgent.ParseAdd("PlayerDB/" + Version);
            Logger.LogInfo($"PlayerDB {Version} loaded. Contributions: {_consent.Value}.");
        }

        private void Update()
        {
            if (UnityInput.Current.GetKeyDown(_windowKey.Value)) _windowOpen = !_windowOpen;
            if (_consent.Value != Consent.Contributing) return;

            if (Time.unscaledTime >= _nextLobbyCheck)
            {
                _nextLobbyCheck = Time.unscaledTime + SecondsBetweenLobbyChecks;
                MeetLobby();
            }
            if (!_sending && _outbox.Unsent > 0 && Time.unscaledTime >= _nextSend) SendUnsent();
        }

        private void MeetLobby()
        {
            try
            {
                NetworkSystem network = NetworkSystem.Instance;
                if (network == null || !network.InRoom || network.SessionIsPrivate) return;

                foreach (NetPlayer gorilla in network.PlayerListOthers)
                {
                    if (gorilla == null || gorilla.IsNull) continue;
                    _outbox.Meet(gorilla.UserId, gorilla.NickName);
                }
                _outbox.Save();
            }
            catch (Exception error)
            {
                _nextLobbyCheck = Time.unscaledTime + 60f;
                Logger.LogError($"Could not read the lobby, trying again in a minute: {error}");
            }
        }

        private async void SendUnsent()
        {
            _sending = true;
            TimeSpan wait = TimeSpan.FromMinutes(1);
            try
            {
                wait = await _outbox.SendBatch(_http, _server.Value, _contributorId.Value);
                _outbox.Save();
            }
            catch (Exception error)
            {
                Logger.LogError($"Sending failed: {error}");
            }
            finally
            {
                _nextSend = Time.unscaledTime + (float)wait.TotalSeconds;
                _sending = false;
            }
        }

        private void OnGUI()
        {
            if (_windowOpen) _window = GUILayout.Window(0x504442, _window, PlayerDbWindow, "PlayerDB " + Version);
        }

        private void PlayerDbWindow(int windowId)
        {
            bool on = _consent.Value == Consent.Contributing;
            GUILayout.Label(on
                ? "PlayerDB is ON. It adds the players you meet to a public database."
                : "PlayerDB is OFF. Nothing is collected or sent.");
            GUILayout.Label("While it is on, it reads the player ID and username of the other players in public lobbies "
                + "you join and sends them to:\n" + _server.Value);
            GUILayout.Label("Those records are public. Anyone can see and download them. "
                + "A random ID is sent with them so contributors can be counted. Your own player ID, lobby codes, "
                + "voice and position are not collected. Private lobbies are skipped.");

            if (on) OutboxControls();
            else if (GUILayout.Button("Turn on")) TurnOn();

            if (GUILayout.Button($"Close (open again with {_windowKey.Value})")) _windowOpen = false;
            GUI.DragWindow();
        }

        private void OutboxControls()
        {
            GUILayout.Label("Server: " + _outbox.ServerState);
            GUILayout.Label($"Waiting to send: {_outbox.Unsent}");
            GUILayout.Label($"Sent this session: {_outbox.Sent}");

            if (GUILayout.Button("Clear unsent records")) ForgetUnsent();
            if (GUILayout.Button("Turn off and clear unsent records")) TurnOff();
        }

        private void TurnOn()
        {
            if (!Guid.TryParse(_contributorId.Value, out _)) _contributorId.Value = Guid.NewGuid().ToString();
            _consent.Value = Consent.Contributing;
            _window.height = 0;
        }

        private void TurnOff()
        {
            _consent.Value = Consent.Declined;
            _window.height = 0;
            ForgetUnsent();
        }

        private void ForgetUnsent()
        {
            try
            {
                _outbox.Forget();
            }
            catch (IOException error)
            {
                Logger.LogError($"Could not delete the unsent records: {error.Message}");
            }
        }

        private void OnDestroy() => _http.Dispose();
    }
}
