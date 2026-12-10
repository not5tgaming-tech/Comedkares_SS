using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace SocialSync
{
    public sealed class SqliteDb : IDisposable
    {
        private const string DllName = "winsqlite3.dll";
        private const int SQLITE_OK = 0;
        private const int SQLITE_ROW = 100;
        private const int SQLITE_DONE = 101;
        private const int SQLITE_INTEGER = 1;
        private const int SQLITE_FLOAT = 2;
        private const int SQLITE_TEXT = 3;
        private const int SQLITE_NULL = 5;
        private static readonly IntPtr SQLITE_TRANSIENT = new IntPtr(-1);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_open(IntPtr filename, out IntPtr ppDb);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_close(IntPtr db);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_exec(IntPtr db, IntPtr sql, IntPtr callback, IntPtr arg, out IntPtr errmsg);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern void sqlite3_free(IntPtr ptr);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr sqlite3_errmsg(IntPtr db);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_prepare_v2(IntPtr db, IntPtr zSql, int nByte, out IntPtr ppStmt, out IntPtr pzTail);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_step(IntPtr stmt);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_finalize(IntPtr stmt);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_bind_null(IntPtr stmt, int idx);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_bind_int64(IntPtr stmt, int idx, long value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_bind_double(IntPtr stmt, int idx, double value);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_bind_text(IntPtr stmt, int idx, IntPtr value, int n, IntPtr destructor);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_column_count(IntPtr stmt);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr sqlite3_column_name(IntPtr stmt, int iCol);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_column_type(IntPtr stmt, int iCol);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern long sqlite3_column_int64(IntPtr stmt, int iCol);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern double sqlite3_column_double(IntPtr stmt, int iCol);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern IntPtr sqlite3_column_text(IntPtr stmt, int iCol);

        [DllImport(DllName, CallingConvention = CallingConvention.Cdecl)]
        private static extern int sqlite3_busy_timeout(IntPtr db, int ms);

        private IntPtr _db;
        private readonly object _sync = new object();

        public SqliteDb(string path)
        {
            IntPtr pathPtr = ToUtf8Ptr(path);
            try
            {
                int rc = sqlite3_open(pathPtr, out _db);
                if (rc != SQLITE_OK)
                {
                    string err = _db != IntPtr.Zero ? FromUtf8Ptr(sqlite3_errmsg(_db)) : ("rc=" + rc);
                    if (_db != IntPtr.Zero) sqlite3_close(_db);
                    _db = IntPtr.Zero;
                    throw new InvalidOperationException("Failed to open SQLite database: " + err);
                }
                sqlite3_busy_timeout(_db, 5000);
                Execute("PRAGMA foreign_keys = ON;");
                Execute("PRAGMA journal_mode = WAL;");
            }
            finally
            {
                Marshal.FreeHGlobal(pathPtr);
            }
        }

        private static IntPtr ToUtf8Ptr(string s)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(s ?? "");
            IntPtr ptr = Marshal.AllocHGlobal(bytes.Length + 1);
            Marshal.Copy(bytes, 0, ptr, bytes.Length);
            Marshal.WriteByte(ptr, bytes.Length, 0);
            return ptr;
        }

        private static string FromUtf8Ptr(IntPtr ptr)
        {
            if (ptr == IntPtr.Zero) return null;
            int len = 0;
            while (Marshal.ReadByte(ptr, len) != 0) len++;
            if (len == 0) return "";
            byte[] buf = new byte[len];
            Marshal.Copy(ptr, buf, 0, len);
            return Encoding.UTF8.GetString(buf);
        }

        public void Execute(string sql)
        {
            lock (_sync)
            {
                IntPtr sqlPtr = ToUtf8Ptr(sql);
                IntPtr errPtr = IntPtr.Zero;
                try
                {
                    int rc = sqlite3_exec(_db, sqlPtr, IntPtr.Zero, IntPtr.Zero, out errPtr);
                    if (rc != SQLITE_OK)
                    {
                        string msg = errPtr != IntPtr.Zero ? FromUtf8Ptr(errPtr) : ("rc=" + rc);
                        throw new InvalidOperationException("SQLite error: " + msg);
                    }
                }
                finally
                {
                    if (errPtr != IntPtr.Zero) sqlite3_free(errPtr);
                    Marshal.FreeHGlobal(sqlPtr);
                }
            }
        }

        public int ExecuteNonQuery(string sql, params object[] args)
        {
            lock (_sync)
            {
                IntPtr stmt = Prepare(sql, args);
                try
                {
                    int rc = sqlite3_step(stmt);
                    if (rc != SQLITE_DONE && rc != SQLITE_ROW)
                    {
                        throw new InvalidOperationException("SQLite step error: " + FromUtf8Ptr(sqlite3_errmsg(_db)));
                    }
                    return rc;
                }
                finally
                {
                    sqlite3_finalize(stmt);
                }
            }
        }

        public List<Dictionary<string, object>> Query(string sql, params object[] args)
        {
            lock (_sync)
            {
                var rows = new List<Dictionary<string, object>>();
                IntPtr stmt = Prepare(sql, args);
                try
                {
                    int colCount = sqlite3_column_count(stmt);
                    var colNames = new string[colCount];
                    for (int i = 0; i < colCount; i++)
                    {
                        colNames[i] = FromUtf8Ptr(sqlite3_column_name(stmt, i));
                    }

                    while (true)
                    {
                        int rc = sqlite3_step(stmt);
                        if (rc == SQLITE_DONE) break;
                        if (rc != SQLITE_ROW)
                        {
                            throw new InvalidOperationException("SQLite query error: " + FromUtf8Ptr(sqlite3_errmsg(_db)));
                        }

                        var row = new Dictionary<string, object>(colCount, StringComparer.Ordinal);
                        for (int i = 0; i < colCount; i++)
                        {
                            int t = sqlite3_column_type(stmt, i);
                            object val;
                            if (t == SQLITE_NULL) val = null;
                            else if (t == SQLITE_INTEGER) val = sqlite3_column_int64(stmt, i);
                            else if (t == SQLITE_FLOAT) val = sqlite3_column_double(stmt, i);
                            else val = FromUtf8Ptr(sqlite3_column_text(stmt, i));
                            row[colNames[i]] = val;
                        }
                        rows.Add(row);
                    }
                }
                finally
                {
                    sqlite3_finalize(stmt);
                }
                return rows;
            }
        }

        public Dictionary<string, object> QuerySingle(string sql, params object[] args)
        {
            var list = Query(sql, args);
            return list.Count > 0 ? list[0] : null;
        }

        private IntPtr Prepare(string sql, object[] args)
        {
            IntPtr sqlPtr = ToUtf8Ptr(sql);
            IntPtr stmt;
            IntPtr tail;
            try
            {
                int rc = sqlite3_prepare_v2(_db, sqlPtr, -1, out stmt, out tail);
                if (rc != SQLITE_OK)
                {
                    throw new InvalidOperationException("SQLite prepare error: " + FromUtf8Ptr(sqlite3_errmsg(_db)) + " | SQL: " + sql);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(sqlPtr);
            }

            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    int idx = i + 1;
                    object val = args[i];
                    if (val == null || val is DBNull)
                    {
                        sqlite3_bind_null(stmt, idx);
                    }
                    else if (val is bool)
                    {
                        sqlite3_bind_int64(stmt, idx, (bool)val ? 1L : 0L);
                    }
                    else if (val is int || val is long || val is short || val is byte)
                    {
                        sqlite3_bind_int64(stmt, idx, Convert.ToInt64(val));
                    }
                    else if (val is double || val is float || val is decimal)
                    {
                        sqlite3_bind_double(stmt, idx, Convert.ToDouble(val));
                    }
                    else
                    {
                        byte[] bytes = Encoding.UTF8.GetBytes(Convert.ToString(val));
                        IntPtr ptr = Marshal.AllocHGlobal(bytes.Length + 1);
                        try
                        {
                            Marshal.Copy(bytes, 0, ptr, bytes.Length);
                            Marshal.WriteByte(ptr, bytes.Length, 0);
                            sqlite3_bind_text(stmt, idx, ptr, bytes.Length, SQLITE_TRANSIENT);
                        }
                        finally
                        {
                            Marshal.FreeHGlobal(ptr);
                        }
                    }
                }
            }

            return stmt;
        }

        public void Dispose()
        {
            lock (_sync)
            {
                if (_db != IntPtr.Zero)
                {
                    sqlite3_close(_db);
                    _db = IntPtr.Zero;
                }
            }
        }
    }
}
