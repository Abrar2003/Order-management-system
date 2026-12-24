import { useEffect, useId, useRef, useState } from "react";
import { changePassword, resetUserPassword } from "../auth/auth.service";
import "../App.css";

const initialForm = {
  current_password: "",
  new_password: "",
  confirm_password: "",
};

const ChangePasswordModal = ({ onClose, onSuccess, resetTarget }) => {
  const dialogRef = useRef(null);
  const fieldId = useId();
  const [form, setForm] = useState(initialForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError("");
    setSuccess("");

    if ((!resetTarget && !form.current_password) || !form.new_password || !form.confirm_password) {
      setError("Please fill all password fields.");
      return;
    }

    if (form.new_password !== form.confirm_password) {
      setError("New passwords do not match.");
      return;
    }

    try {
      setSaving(true);
      const response = resetTarget
        ? await resetUserPassword(resetTarget.id, form)
        : await changePassword(form);
      setSuccess(response?.message || "Password updated successfully.");
      setForm(initialForm);
      onSuccess?.();
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to save the password.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="modal d-block om-modal-backdrop border-0 p-0 mw-100 mh-100"
      aria-labelledby={`${fieldId}-title`}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title" id={`${fieldId}-title`}>
              {resetTarget ? "Reset Password" : "Change Password"}
            </h5>
            <button
              type="button"
              className="btn-close"
              aria-label="Close"
              onClick={onClose}
              disabled={saving}
            />
          </div>

          <form onSubmit={handleSubmit}>
            <div className="modal-body d-grid gap-3">
              {resetTarget ? (
                <p className="mb-0">Set a new password for <strong>{resetTarget.label}</strong>.</p>
              ) : (
                <div>
                  <label htmlFor={`${fieldId}-current`} className="form-label">Current Password</label>
                  <input
                    id={`${fieldId}-current`}
                    type="password"
                    name="current_password"
                    autoComplete="current-password"
                    className="form-control"
                    value={form.current_password}
                    onChange={handleChange}
                    disabled={saving}
                    required
                  />
                </div>
              )}

              <div>
                <label htmlFor={`${fieldId}-new`} className="form-label">New Password</label>
                <input
                  id={`${fieldId}-new`}
                  type="password"
                  name="new_password"
                  autoComplete="new-password"
                  minLength={6}
                  className="form-control"
                  value={form.new_password}
                  onChange={handleChange}
                  disabled={saving}
                  required
                />
              </div>

              <div>
                <label htmlFor={`${fieldId}-confirm`} className="form-label">Confirm New Password</label>
                <input
                  id={`${fieldId}-confirm`}
                  type="password"
                  name="confirm_password"
                  autoComplete="new-password"
                  className="form-control"
                  value={form.confirm_password}
                  onChange={handleChange}
                  disabled={saving}
                  required
                />
              </div>

              {error && <div className="alert alert-danger mb-0" role="alert">{error}</div>}
              {success && <div className="alert alert-success mb-0" role="status">{success}</div>}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={onClose}
                disabled={saving}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving..." : resetTarget ? "Reset Password" : "Update Password"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </dialog>
  );
};

export default ChangePasswordModal;
