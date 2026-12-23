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
    /// <summary>
    /// Holds records that were not sent yet, on disk so they survive offline sessions, and uploads them.
    /// Has no Unity dependency. Not thread-safe: use it from one thread.
    /// </summary>
    public sealed class ContributionQueue
    {
        // Must match MAX_BATCH in backend/src/index.js.
        public const int BatchSize = 50;
        public const int MaxPending = 5000;

        private static readonly TimeSpan MaxRetryDelay = TimeSpan.FromMinutes(10);

        private readonly string _path;
        private readonly Dictionary<string, string> _pending;
        private readonly Dictionary<string, string> _seenThisSession = new Dictionary<string, string>();
        private bool _unsaved;
        private int _failures;

        public ContributionQueue(string path)
        {
            _path = path;
            _pending = Load(path);
        }

        public int PendingCount => _pending.Count;

        public int SentCount { get; private set; }

        public string Status { get; private set; } = "Waiting for players";

        /// <summary>Queues a player unless the same ID and username were already queued this session.</summary>
        public void Add(string userId, string username)
        {
            userId = userId?.Trim().ToUpperInvariant();
            username = NormalizeUsername(username);
            if (string.IsNullOrEmpty(userId) || username.Length == 0) return;
            if (_seenThisSession.TryGetValue(userId, out string known) && known == username) return;
            if (_pending.Count >= MaxPending && !_pending.ContainsKey(userId)) return;

            _seenThisSession[userId] = username;
            _pending[userId] = username;
            _unsaved = true;
        }

        /// <summary>Writes pending records to disk if they changed.</summary>
        public void Save()
        {
            if (!_unsaved) return;
            string temporary = _path + ".tmp";
            File.WriteAllText(temporary, JsonConvert.SerializeObject(_pending));
            if (File.Exists(_path)) File.Replace(temporary, _path, null);
            else File.Move(temporary, _path);
            _unsaved = false;
        }

        /// <summary>Forgets every record that was not sent and deletes the local file.</summary>
        public void Clear()
        {
            _pending.Clear();
            _seenThisSession.Clear();
            _unsaved = false;
            Status = "Waiting for players";
            File.Delete(_path);
        }

        /// <summary>
        /// Sends one batch. Records leave the queue only after the server confirmed them.
        /// Returns how long to wait before the next call.
        /// </summary>
        public async Task<TimeSpan> UploadAsync(HttpClient http, string apiUrl, string contributorId)
        {
            KeyValuePair<string, string>[] batch = _pending.Take(BatchSize).ToArray();
            string body = JsonConvert.SerializeObject(new
            {
                contributor_id = contributorId,
                players = batch.Select(record => new { user_id = record.Key, username = record.Value })
            });

            TimeSpan? serverDelay = null;
            try
            {
                using (var content = new StringContent(body, Encoding.UTF8, "application/json"))
                using (HttpResponseMessage response = await http.PostAsync(apiUrl.TrimEnd('/') + "/api/submissions", content))
                {
                    if (response.IsSuccessStatusCode)
                    {
                        Confirm(batch);
                        _failures = 0;
                        Status = "Connected";
                        // The server allows 10 submissions a minute.
                        return TimeSpan.FromSeconds(_pending.Count > 0 ? 10 : 30);
                    }
                    serverDelay = response.Headers.RetryAfter?.Delta;
                    Status = (int)response.StatusCode == 429
                        ? "Server asked to slow down, will retry"
                        : $"Server error {(int)response.StatusCode}, will retry";
                }
            }
            catch (Exception error) when (error is HttpRequestException || error is TaskCanceledException)
            {
                Status = "Offline, will retry";
            }

            double seconds = 30 * Math.Pow(2, Math.Min(_failures++, 10));
            TimeSpan delay = TimeSpan.FromSeconds(Math.Min(seconds, MaxRetryDelay.TotalSeconds));
            return serverDelay > delay ? serverDelay.Value : delay;
        }

        private void Confirm(IEnumerable<KeyValuePair<string, string>> batch)
        {
            foreach (KeyValuePair<string, string> record in batch)
            {
                // A player renamed during the upload stays queued with the new name.
                if (!_pending.TryGetValue(record.Key, out string username) || username != record.Value) continue;
                _pending.Remove(record.Key);
                SentCount++;
                _unsaved = true;
            }
        }

        /// <summary>Same rule the game and the server use: ASCII letters and digits, upper case, at most 12.</summary>
        private static string NormalizeUsername(string username)
        {
            IEnumerable<char> allowed = (username ?? "").ToUpperInvariant()
                .Where(c => (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))
                .Take(12);
            return string.Concat(allowed);
        }

        private static Dictionary<string, string> Load(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    return JsonConvert.DeserializeObject<Dictionary<string, string>>(File.ReadAllText(path))
                        ?? new Dictionary<string, string>();
                }
            }
            catch (Exception error) when (error is JsonException || error is IOException)
            {
                // A damaged file only costs unsent records, which will be met again.
            }
            return new Dictionary<string, string>();
        }
    }
}
