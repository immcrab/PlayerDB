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
        public const string Version = "1.3.0";

        private const string PlayerDbServer = "https://playerdb.cmods.lol";
        private const string TermsPage = PlayerDbServer + "/terms";
        // Same date as terms.html. Changing it stops contributing until the player agrees again.
        private const string TermsDate = "2026-12-23";
        private const float SecondsBetweenLobbyChecks = 2f;

        private readonly HttpClient _http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };

        private ConfigEntry<Consent> _consent;
        private ConfigEntry<string> _contributorId;
        private ConfigEntry<string> _termsAgreed;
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
                "Contributing = share records. Declined = collect and send nothing. NotAsked = the panel asks, and nothing is collected.");
            _contributorId = Config.Bind("Contributions", "ContributorId", "",
                "Random ID made when contributing starts. Used only to count contributors.");
            _termsAgreed = Config.Bind("Contributions", "TermsAgreed", "",
                "Date of the terms the player agreed to. Nothing is collected unless it matches the current terms.");
            _server = Config.Bind("Server", "ApiUrl", PlayerDbServer, "PlayerDB server that receives records.");
            _windowKey = Config.Bind("Interface", "PanelKey", KeyCode.F8, "Opens the PlayerDB panel on the desktop window.");

            _outbox = new LobbyOutbox(Path.Combine(Paths.ConfigPath, "PlayerDB.pending.json"));
            _windowOpen = !IsOn && _consent.Value != Consent.Declined;
            _http.DefaultRequestHeaders.UserAgent.ParseAdd("PlayerDB/" + Version);
            Logger.LogInfo($"PlayerDB {Version} loaded. Contributing: {IsOn}.");
        }

        private bool IsOn => _consent.Value == Consent.Contributing && _termsAgreed.Value == TermsDate;

        private void Update()
        {
            if (UnityInput.Current.GetKeyDown(_windowKey.Value)) _windowOpen = !_windowOpen;
            if (!IsOn) return;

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
            GUILayout.Label(IsOn
                ? "PlayerDB is ON. It adds the players you meet to a public database."
                : "PlayerDB is OFF. Nothing is collected or sent.");
            GUILayout.Label("While it is on, it reads the player ID and username of the other players in public lobbies "
                + "you join and sends them to:\n" + _server.Value);
            GUILayout.Label("Those records are public. Anyone can see and download them. "
                + "A random ID is sent with them so contributors can be counted. Your own player ID, lobby codes, "
                + "voice and position are not collected. Private lobbies are skipped.");

            GUILayout.Label("WARNING: Another Axiom has not approved this mod, and using it may break their rules. "
                + "Your account could be banned temporarily or permanently. You use it at your own risk. "
                + "PlayerDB stays off until you agree to the terms.");
            if (GUILayout.Button("Read the terms and privacy")) Application.OpenURL(TermsPage);

            if (IsOn) OutboxControls();
            else AgreementControls();

            if (GUILayout.Button($"Close (open again with {_windowKey.Value})")) _windowOpen = false;
            GUI.DragWindow();
        }

        private void AgreementControls()
        {
            if (GUILayout.Button("I agree to the terms, turn PlayerDB on")) TurnOn();
            if (_consent.Value != Consent.Declined && GUILayout.Button("No, keep it off"))
            {
                TurnOff();
                _windowOpen = false;
            }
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
            _termsAgreed.Value = TermsDate;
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
