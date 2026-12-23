using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;

namespace PlayerDB
{
    public sealed class LobbyOutbox
    {
        public const int BatchSize = 50;
        public const int MaxUnsent = 5000;

        private static readonly TimeSpan LongestWait = TimeSpan.FromMinutes(10);

        private readonly string _file;
        private readonly Dictionary<string, string> _unsent;
        private readonly Dictionary<string, string> _metThisSession = new Dictionary<string, string>();
        private bool _dirty;
        private int _failedTries;

        public LobbyOutbox(string file)
        {
            _file = file;
            _unsent = ReadUnsent(file);
        }

        public int Unsent => _unsent.Count;

        public int Sent { get; private set; }

        public string ServerState { get; private set; } = "Waiting for players";

        public void Meet(string userId, string nickname)
        {
            userId = userId?.Trim().ToUpperInvariant();
            nickname = CleanNickname(nickname);
            if (string.IsNullOrEmpty(userId) || nickname.Length == 0) return;
            if (_metThisSession.TryGetValue(userId, out string known) && known == nickname) return;
            if (_unsent.Count >= MaxUnsent && !_unsent.ContainsKey(userId)) return;

            _metThisSession[userId] = nickname;
            _unsent[userId] = nickname;
            _dirty = true;
        }

        public void Save()
        {
            if (!_dirty) return;
            string fresh = _file + ".tmp";
            File.WriteAllText(fresh, JsonConvert.SerializeObject(_unsent));
            if (File.Exists(_file)) File.Replace(fresh, _file, null);
            else File.Move(fresh, _file);
            _dirty = false;
        }

        public void Forget()
        {
            _unsent.Clear();
            _metThisSession.Clear();
            _dirty = false;
            ServerState = "Waiting for players";
            File.Delete(_file);
        }

        public async Task<TimeSpan> SendBatch(HttpClient http, string server, string contributorId)
        {
            KeyValuePair<string, string>[] batch = _unsent.Take(BatchSize).ToArray();
            string submission = JsonConvert.SerializeObject(new
            {
                contributor_id = contributorId,
                players = batch.Select(player => new { user_id = player.Key, username = player.Value })
            });

            TimeSpan? askedToWait = null;
            try
            {
                using (var json = new StringContent(submission, Encoding.UTF8, "application/json"))
                using (HttpResponseMessage reply = await http.PostAsync(server.TrimEnd('/') + "/api/submissions", json))
                {
                    if (reply.IsSuccessStatusCode)
                    {
                        MarkSent(batch);
                        _failedTries = 0;
                        ServerState = "Connected";
                        return TimeSpan.FromSeconds(_unsent.Count > 0 ? 10 : 30);
                    }
                    askedToWait = reply.Headers.RetryAfter?.Delta;
                    ServerState = (int)reply.StatusCode == 429
                        ? "Server asked to slow down, will retry"
                        : $"Server error {(int)reply.StatusCode}, will retry";
                }
            }
            catch (Exception error) when (error is HttpRequestException || error is TaskCanceledException)
            {
                ServerState = "Offline, will retry";
            }

            double seconds = 30 * Math.Pow(2, Math.Min(_failedTries++, 10));
            TimeSpan wait = TimeSpan.FromSeconds(Math.Min(seconds, LongestWait.TotalSeconds));
            return askedToWait > wait ? askedToWait.Value : wait;
        }

        private void MarkSent(IEnumerable<KeyValuePair<string, string>> batch)
        {
            foreach (KeyValuePair<string, string> player in batch)
            {
                bool renamedMeanwhile = !_unsent.TryGetValue(player.Key, out string nickname) || nickname != player.Value;
                if (renamedMeanwhile) continue;
                _unsent.Remove(player.Key);
                Sent++;
                _dirty = true;
            }
        }

        private static string CleanNickname(string nickname)
        {
            IEnumerable<char> allowed = (nickname ?? "").ToUpperInvariant()
                .Where(c => (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
                .Take(12);
            return string.Concat(allowed);
        }

        private static Dictionary<string, string> ReadUnsent(string file)
        {
            try
            {
                if (File.Exists(file))
                {
                    return JsonConvert.DeserializeObject<Dictionary<string, string>>(File.ReadAllText(file))
                        ?? new Dictionary<string, string>();
                }
            }
            catch (Exception error) when (error is JsonException || error is IOException)
            {
                return new Dictionary<string, string>();
            }
            return new Dictionary<string, string>();
        }
    }
}
