/** The Unity side of Unity Link (unity.ts): an editor script Artex writes into a linked Unity project
 *  (Assets/Editor/Artex/ArtexLink.cs). The first line names its version: Artex replaces older ones. {{PORT}} is the
 *  Artex server's port when it was written (Preferences > Artex Link in Unity changes the address). */
export const UNITY_SCRIPT_VERSION = 1

export const UNITY_SCRIPT = String.raw`// ArtexLink v1 (written by Artex, which replaces it with newer versions: edits here are lost)
// Artex writes textures over files in this project. Every second this asks Artex for a send to this project, reimports
// the texture, renders the camera tagged MainCamera at the Game view's size and posts the PNG back to Artex.
// Tools > Artex > Capture Game View sends a picture by hand. Preferences > Artex Link: address, on/off, status.
#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.Networking;

namespace Artex
{
    [InitializeOnLoad]
    public static class ArtexLink
    {
        const string UrlKey = "ArtexLink.Url";
        const string OnKey = "ArtexLink.On";
        const string DefaultUrl = "http://127.0.0.1:{{PORT}}";

        public static string Url
        {
            get { return EditorPrefs.GetString(UrlKey, DefaultUrl).Trim().TrimEnd('/'); }
            set { if (string.IsNullOrWhiteSpace(value)) EditorPrefs.DeleteKey(UrlKey); else EditorPrefs.SetString(UrlKey, value.Trim()); }
        }

        public static bool On
        {
            get { return EditorPrefs.GetBool(OnKey, true); }
            set { EditorPrefs.SetBool(OnKey, value); }
        }

        public static string Status = "Waiting for Artex";

        [Serializable] class Next { public string id; public string asset; }
        [Serializable] class Failure { public string id; public string error; }

        static readonly string Root = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
        static readonly List<UnityWebRequest> posts = new List<UnityWebRequest>();
        static UnityWebRequest poll;
        static double nextPoll;
        static Next job;
        static double captureAt;

        static ArtexLink()
        {
            EditorApplication.update += Update;
        }

        static double Now { get { return EditorApplication.timeSinceStartup; } }

        static void Update()
        {
            for (int i = posts.Count - 1; i >= 0; i--)
            {
                if (!posts[i].isDone) continue;
                if (posts[i].result != UnityWebRequest.Result.Success)
                    Debug.LogWarning("[Artex] " + posts[i].error + " " + (posts[i].downloadHandler != null ? posts[i].downloadHandler.text : ""));
                posts[i].Dispose();
                posts.RemoveAt(i);
            }
            if (!On) return;
            if (job != null)
            {
                // A moment for the new texture to reach the GPU and the views to redraw.
                if (Now < captureAt) { EditorApplication.QueuePlayerLoopUpdate(); return; }
                var j = job;
                job = null;
                Capture(j.id);
                return;
            }
            if (poll != null)
            {
                if (!poll.isDone) return;
                var r = poll;
                poll = null;
                if (r.result == UnityWebRequest.Result.Success)
                {
                    Status = "Connected to Artex (" + Url + ")";
                    var n = JsonUtility.FromJson<Next>(r.downloadHandler.text);
                    if (n != null && !string.IsNullOrEmpty(n.id)) Begin(n);
                }
                else Status = "Artex is not answering at " + Url;
                r.Dispose();
                return;
            }
            if (Now < nextPoll) return;
            nextPoll = Now + 1.0;
            poll = UnityWebRequest.Get(Url + "/api/unity/next?root=" + Uri.EscapeDataString(Root)
                + "&unity=" + Uri.EscapeDataString(Application.unityVersion)
                + "&product=" + Uri.EscapeDataString(Application.productName));
            poll.timeout = 3;
            poll.SendWebRequest();
        }

        static void Begin(Next n)
        {
            try
            {
                AssetDatabase.ImportAsset(n.asset, ImportAssetOptions.ForceUpdate);
            }
            catch (Exception e)
            {
                Fail(n.id, e.Message);
                return;
            }
            if (AssetDatabase.LoadAssetAtPath<Texture>(n.asset) == null)
            {
                Fail(n.id, "No texture at " + n.asset);
                return;
            }
            Status = "Reimported " + n.asset;
            job = n;
            captureAt = Now + 0.5;
            UnityEditorInternal.InternalEditorUtility.RepaintAllViews();
        }

        /** The game camera: the one tagged MainCamera, else the first enabled one that draws to the screen. */
        static Camera GameCamera()
        {
            var main = Camera.main;
            if (main != null && main.isActiveAndEnabled) return main;
            Camera best = null;
            foreach (var c in Camera.allCameras)
                if (c.targetTexture == null && (best == null || c.depth < best.depth)) best = c;
            return best;
        }

        /** The game camera's picture at the Game view's size, as PNG. */
        public static byte[] Render(out string error)
        {
            error = null;
            var cam = GameCamera();
            if (cam == null)
            {
                error = "No camera in the open scene (tag one MainCamera)";
                return null;
            }
            var size = Handles.GetMainGameViewSize();
            int w = (int)size.x, h = (int)size.y;
            if (w < 16 || h < 16) { w = 1920; h = 1080; }
            w = Mathf.Min(w, 4096);
            h = Mathf.Min(h, 4096);
            var rt = RenderTexture.GetTemporary(w, h, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
            var target = cam.targetTexture;
            var active = RenderTexture.active;
            var tex = new Texture2D(w, h, TextureFormat.RGB24, false);
            try
            {
                bool done = false;
#if UNITY_2023_1_OR_NEWER
                // URP / HDRP: the camera with its stack and post-processing.
                if (UnityEngine.Rendering.GraphicsSettings.currentRenderPipeline != null)
                {
                    var req = new UnityEngine.Rendering.RenderPipeline.StandardRequest { destination = rt };
                    if (UnityEngine.Rendering.RenderPipeline.SupportsRenderRequest(cam, req))
                    {
                        UnityEngine.Rendering.RenderPipeline.SubmitRenderRequest(cam, req);
                        done = true;
                    }
                }
#endif
                if (!done)
                {
                    cam.targetTexture = rt;
                    cam.Render();
                }
                RenderTexture.active = rt;
                tex.ReadPixels(new Rect(0, 0, w, h), 0, 0);
                tex.Apply();
                return tex.EncodeToPNG();
            }
            finally
            {
                cam.targetTexture = target;
                RenderTexture.active = active;
                RenderTexture.ReleaseTemporary(rt);
                UnityEngine.Object.DestroyImmediate(tex);
            }
        }

        /** Render and post: for a send (id) or by hand (null: Artex puts it with this project's latest send). */
        public static void Capture(string id)
        {
            string error;
            byte[] png;
            try
            {
                png = Render(out error);
            }
            catch (Exception e)
            {
                png = null;
                error = e.Message;
            }
            if (png == null)
            {
                Status = "Capture failed: " + error;
                if (id != null) Fail(id, error);
                else Debug.LogWarning("[Artex] " + error);
                return;
            }
            Post("/api/unity/capture?root=" + Uri.EscapeDataString(Root) + (id != null ? "&id=" + Uri.EscapeDataString(id) : ""), png, "image/png");
            Status = "Sent a capture to Artex";
        }

        static void Fail(string id, string error)
        {
            Post("/api/unity/failed", Encoding.UTF8.GetBytes(JsonUtility.ToJson(new Failure { id = id, error = error ?? "failed" })), "application/json");
        }

        static void Post(string route, byte[] body, string type)
        {
            var r = new UnityWebRequest(Url + route, "POST") { uploadHandler = new UploadHandlerRaw(body), downloadHandler = new DownloadHandlerBuffer(), timeout = 30 };
            r.SetRequestHeader("Content-Type", type);
            // Artex takes changes only from its own pages and tools.
            r.SetRequestHeader("X-Studio", "1");
            r.SendWebRequest();
            posts.Add(r);
        }

        [MenuItem("Tools/Artex/Capture Game View")]
        static void CaptureNow()
        {
            Capture(null);
        }

        [MenuItem("Tools/Artex/Settings")]
        static void OpenSettings()
        {
            SettingsService.OpenUserPreferences("Preferences/Artex Link");
        }

        [SettingsProvider]
        static SettingsProvider Preferences()
        {
            return new SettingsProvider("Preferences/Artex Link", SettingsScope.User)
            {
                guiHandler = _ =>
                {
                    var on = EditorGUILayout.Toggle("Take sends from Artex", On);
                    if (on != On) On = on;
                    var url = EditorGUILayout.DelayedTextField("Artex address", Url);
                    if (url != Url) Url = url;
                    EditorGUILayout.HelpBox(Status, MessageType.None);
                    if (GUILayout.Button("Capture Game View now", GUILayout.Width(200))) Capture(null);
                },
            };
        }
    }
}
#endif
`
