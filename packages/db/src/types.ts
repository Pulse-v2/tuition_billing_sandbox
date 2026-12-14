export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      adjustments: {
        Row: {
          amount_cents: number;
          created_at: string;
          created_by: string | null;
          family_id: string;
          id: string;
          journal_entry_id: string | null;
          reason: string;
          school_id: string;
        };
        Insert: {
          amount_cents: number;
          created_at?: string;
          created_by?: string | null;
          family_id: string;
          id?: string;
          journal_entry_id?: string | null;
          reason: string;
          school_id: string;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          created_by?: string | null;
          family_id?: string;
          id?: string;
          journal_entry_id?: string | null;
          reason?: string;
          school_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "adjustments_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "adjustments_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "adjustments_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "adjustments_journal_entry_id_fkey";
            columns: ["journal_entry_id"];
            isOneToOne: false;
            referencedRelation: "journal_entries";
            referencedColumns: ["id"];
          },
        ];
      };
      audit_log: {
        Row: {
          action: string;
          actor_id: string | null;
          after: Json | null;
          before: Json | null;
          created_at: string;
          entity: string;
          entity_id: string;
          id: string;
          school_id: string;
        };
        Insert: {
          action: string;
          actor_id?: string | null;
          after?: Json | null;
          before?: Json | null;
          created_at?: string;
          entity: string;
          entity_id: string;
          id?: string;
          school_id: string;
        };
        Update: {
          action?: string;
          actor_id?: string | null;
          after?: Json | null;
          before?: Json | null;
          created_at?: string;
          entity?: string;
          entity_id?: string;
          id?: string;
          school_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "audit_log_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      chaos_flags: {
        Row: {
          created_at: string;
          expires_at: string | null;
          id: string;
          key: string;
          params: Json;
          school_id: string;
          set_by: string | null;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          key: string;
          params?: Json;
          school_id: string;
          set_by?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          expires_at?: string | null;
          id?: string;
          key?: string;
          params?: Json;
          school_id?: string;
          set_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "chaos_flags_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      discounts: {
        Row: {
          active: boolean;
          created_at: string;
          id: string;
          kind: string;
          name: string;
          rule: Json;
          school_id: string;
          scope: string;
          updated_at: string;
          value: number;
        };
        Insert: {
          active?: boolean;
          created_at?: string;
          id?: string;
          kind: string;
          name: string;
          rule?: Json;
          school_id: string;
          scope: string;
          updated_at?: string;
          value: number;
        };
        Update: {
          active?: boolean;
          created_at?: string;
          id?: string;
          kind?: string;
          name?: string;
          rule?: Json;
          school_id?: string;
          scope?: string;
          updated_at?: string;
          value?: number;
        };
        Relationships: [
          {
            foreignKeyName: "discounts_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      documents: {
        Row: {
          byte_size: number;
          created_at: string;
          family_id: string;
          generated_at: string;
          id: string;
          invoice_id: string | null;
          kind: string;
          ledger_line_count: number | null;
          period: string;
          school_id: string;
          sha256: string;
          storage_path: string;
          updated_at: string;
          version: number;
        };
        Insert: {
          byte_size: number;
          created_at?: string;
          family_id: string;
          generated_at: string;
          id?: string;
          invoice_id?: string | null;
          kind: string;
          ledger_line_count?: number | null;
          period: string;
          school_id: string;
          sha256: string;
          storage_path: string;
          updated_at?: string;
          version?: number;
        };
        Update: {
          byte_size?: number;
          created_at?: string;
          family_id?: string;
          generated_at?: string;
          id?: string;
          invoice_id?: string | null;
          kind?: string;
          ledger_line_count?: number | null;
          period?: string;
          school_id?: string;
          sha256?: string;
          storage_path?: string;
          updated_at?: string;
          version?: number;
        };
        Relationships: [
          {
            foreignKeyName: "documents_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "documents_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "documents_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "documents_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: true;
            referencedRelation: "invoices";
            referencedColumns: ["id"];
          },
        ];
      };
      enrollments: {
        Row: {
          created_at: string;
          ends_on: string | null;
          fee_plan_id: string;
          id: string;
          school_id: string;
          starts_on: string;
          student_id: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          ends_on?: string | null;
          fee_plan_id: string;
          id?: string;
          school_id: string;
          starts_on: string;
          student_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          ends_on?: string | null;
          fee_plan_id?: string;
          id?: string;
          school_id?: string;
          starts_on?: string;
          student_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "enrollments_fee_plan_same_school_fk";
            columns: ["fee_plan_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "fee_plans";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "enrollments_student_same_school_fk";
            columns: ["student_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "students";
            referencedColumns: ["id", "school_id"];
          },
        ];
      };
      families: {
        Row: {
          billing_email: string;
          created_at: string;
          default_payment_method_id: string | null;
          id: string;
          name: string;
          phone: string | null;
          school_id: string;
          status: string;
          stripe_customer_id: string | null;
          updated_at: string;
        };
        Insert: {
          billing_email: string;
          created_at?: string;
          default_payment_method_id?: string | null;
          id?: string;
          name: string;
          phone?: string | null;
          school_id: string;
          status?: string;
          stripe_customer_id?: string | null;
          updated_at?: string;
        };
        Update: {
          billing_email?: string;
          created_at?: string;
          default_payment_method_id?: string | null;
          id?: string;
          name?: string;
          phone?: string | null;
          school_id?: string;
          status?: string;
          stripe_customer_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "families_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      family_discounts: {
        Row: {
          created_at: string;
          discount_id: string;
          family_id: string;
          id: string;
          school_id: string;
        };
        Insert: {
          created_at?: string;
          discount_id: string;
          family_id: string;
          id?: string;
          school_id: string;
        };
        Update: {
          created_at?: string;
          discount_id?: string;
          family_id?: string;
          id?: string;
          school_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "family_discounts_discount_same_school_fk";
            columns: ["discount_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "discounts";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "family_discounts_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "family_discounts_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "family_discounts_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
        ];
      };
      fee_plans: {
        Row: {
          active: boolean;
          amount_cents: number;
          created_at: string;
          frequency: string;
          id: string;
          name: string;
          school_id: string;
          updated_at: string;
        };
        Insert: {
          active?: boolean;
          amount_cents: number;
          created_at?: string;
          frequency?: string;
          id?: string;
          name: string;
          school_id: string;
          updated_at?: string;
        };
        Update: {
          active?: boolean;
          amount_cents?: number;
          created_at?: string;
          frequency?: string;
          id?: string;
          name?: string;
          school_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "fee_plans_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      guardians: {
        Row: {
          created_at: string;
          email: string | null;
          family_id: string;
          id: string;
          is_primary: boolean;
          name: string;
          phone: string | null;
          profile_id: string | null;
          school_id: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          email?: string | null;
          family_id: string;
          id?: string;
          is_primary?: boolean;
          name: string;
          phone?: string | null;
          profile_id?: string | null;
          school_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          email?: string | null;
          family_id?: string;
          id?: string;
          is_primary?: boolean;
          name?: string;
          phone?: string | null;
          profile_id?: string | null;
          school_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "guardians_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "guardians_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "guardians_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "guardians_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
        ];
      };
      invoice_lines: {
        Row: {
          amount_cents: number;
          created_at: string;
          description: string;
          id: string;
          invoice_id: string;
          kind: string;
          position: number;
          school_id: string;
          student_id: string | null;
        };
        Insert: {
          amount_cents: number;
          created_at?: string;
          description: string;
          id?: string;
          invoice_id: string;
          kind: string;
          position: number;
          school_id: string;
          student_id?: string | null;
        };
        Update: {
          amount_cents?: number;
          created_at?: string;
          description?: string;
          id?: string;
          invoice_id?: string;
          kind?: string;
          position?: number;
          school_id?: string;
          student_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "invoice_lines_invoice_same_school_fk";
            columns: ["invoice_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "invoices";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "invoice_lines_student_same_school_fk";
            columns: ["student_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "students";
            referencedColumns: ["id", "school_id"];
          },
        ];
      };
      invoices: {
        Row: {
          created_at: string;
          discount_cents: number;
          due_date: string;
          family_id: string;
          id: string;
          journal_entry_id: string | null;
          period: string;
          school_id: string;
          status: string;
          subtotal_cents: number;
          total_cents: number;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          discount_cents: number;
          due_date: string;
          family_id: string;
          id?: string;
          journal_entry_id?: string | null;
          period: string;
          school_id: string;
          status?: string;
          subtotal_cents: number;
          total_cents: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          discount_cents?: number;
          due_date?: string;
          family_id?: string;
          id?: string;
          journal_entry_id?: string | null;
          period?: string;
          school_id?: string;
          status?: string;
          subtotal_cents?: number;
          total_cents?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "invoices_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "invoices_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "invoices_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "invoices_journal_entry_id_fkey";
            columns: ["journal_entry_id"];
            isOneToOne: false;
            referencedRelation: "journal_entries";
            referencedColumns: ["id"];
          },
        ];
      };
      jobs: {
        Row: {
          attempts: number;
          created_at: string;
          finished_at: string | null;
          id: string;
          idempotency_key: string | null;
          last_error: string | null;
          locked_by: string | null;
          locked_until: string | null;
          max_attempts: number;
          payload: Json;
          priority: number;
          result: Json | null;
          run_at: string;
          school_id: string | null;
          status: string;
          type: string;
          updated_at: string;
        };
        Insert: {
          attempts?: number;
          created_at?: string;
          finished_at?: string | null;
          id?: string;
          idempotency_key?: string | null;
          last_error?: string | null;
          locked_by?: string | null;
          locked_until?: string | null;
          max_attempts?: number;
          payload?: Json;
          priority?: number;
          result?: Json | null;
          run_at?: string;
          school_id?: string | null;
          status?: string;
          type: string;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          created_at?: string;
          finished_at?: string | null;
          id?: string;
          idempotency_key?: string | null;
          last_error?: string | null;
          locked_by?: string | null;
          locked_until?: string | null;
          max_attempts?: number;
          payload?: Json;
          priority?: number;
          result?: Json | null;
          run_at?: string;
          school_id?: string | null;
          status?: string;
          type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "jobs_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      journal_entries: {
        Row: {
          created_at: string;
          created_by: string | null;
          id: string;
          idempotency_key: string;
          kind: string;
          memo: string | null;
          ref_id: string | null;
          ref_type: string | null;
          school_id: string;
        };
        Insert: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          idempotency_key: string;
          kind: string;
          memo?: string | null;
          ref_id?: string | null;
          ref_type?: string | null;
          school_id: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          id?: string;
          idempotency_key?: string;
          kind?: string;
          memo?: string | null;
          ref_id?: string | null;
          ref_type?: string | null;
          school_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "journal_entries_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      journal_lines: {
        Row: {
          account_id: string;
          amount_cents: number;
          created_at: string;
          entry_id: string;
          id: string;
          school_id: string;
        };
        Insert: {
          account_id: string;
          amount_cents: number;
          created_at?: string;
          entry_id: string;
          id?: string;
          school_id: string;
        };
        Update: {
          account_id?: string;
          amount_cents?: number;
          created_at?: string;
          entry_id?: string;
          id?: string;
          school_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "journal_lines_account_same_school_fk";
            columns: ["account_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "ledger_accounts";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "journal_lines_entry_same_school_fk";
            columns: ["entry_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "journal_entries";
            referencedColumns: ["id", "school_id"];
          },
        ];
      };
      ledger_accounts: {
        Row: {
          code: string;
          created_at: string;
          family_id: string | null;
          id: string;
          school_id: string;
        };
        Insert: {
          code: string;
          created_at?: string;
          family_id?: string | null;
          id?: string;
          school_id: string;
        };
        Update: {
          code?: string;
          created_at?: string;
          family_id?: string | null;
          id?: string;
          school_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ledger_accounts_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "ledger_accounts_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "ledger_accounts_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "ledger_accounts_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      mailbox: {
        Row: {
          body: string;
          channel: string;
          created_at: string;
          id: string;
          notification_id: string;
          provider_message_id: string;
          school_id: string;
          subject: string | null;
          to_address: string;
        };
        Insert: {
          body: string;
          channel: string;
          created_at?: string;
          id?: string;
          notification_id: string;
          provider_message_id: string;
          school_id: string;
          subject?: string | null;
          to_address: string;
        };
        Update: {
          body?: string;
          channel?: string;
          created_at?: string;
          id?: string;
          notification_id?: string;
          provider_message_id?: string;
          school_id?: string;
          subject?: string | null;
          to_address?: string;
        };
        Relationships: [
          {
            foreignKeyName: "mailbox_notification_id_fkey";
            columns: ["notification_id"];
            isOneToOne: true;
            referencedRelation: "notifications";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "mailbox_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      memberships: {
        Row: {
          created_at: string;
          family_id: string | null;
          id: string;
          profile_id: string;
          role: string;
          school_id: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          family_id?: string | null;
          id?: string;
          profile_id: string;
          role: string;
          school_id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          family_id?: string | null;
          id?: string;
          profile_id?: string;
          role?: string;
          school_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "memberships_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "memberships_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "memberships_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "memberships_profile_id_fkey";
            columns: ["profile_id"];
            isOneToOne: false;
            referencedRelation: "profiles";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "memberships_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      notifications: {
        Row: {
          attempts: number;
          body: string;
          channel: string;
          created_at: string;
          family_id: string;
          id: string;
          idempotency_key: string;
          invoice_id: string | null;
          last_error: string | null;
          provider: string | null;
          provider_message_id: string | null;
          school_id: string;
          sent_at: string | null;
          status: string;
          subject: string | null;
          template: string;
          to_address: string;
          updated_at: string;
        };
        Insert: {
          attempts?: number;
          body: string;
          channel: string;
          created_at?: string;
          family_id: string;
          id?: string;
          idempotency_key: string;
          invoice_id?: string | null;
          last_error?: string | null;
          provider?: string | null;
          provider_message_id?: string | null;
          school_id: string;
          sent_at?: string | null;
          status?: string;
          subject?: string | null;
          template: string;
          to_address: string;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          body?: string;
          channel?: string;
          created_at?: string;
          family_id?: string;
          id?: string;
          idempotency_key?: string;
          invoice_id?: string | null;
          last_error?: string | null;
          provider?: string | null;
          provider_message_id?: string | null;
          school_id?: string;
          sent_at?: string | null;
          status?: string;
          subject?: string | null;
          template?: string;
          to_address?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "notifications_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "notifications_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "notifications_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "notifications_invoice_id_fkey";
            columns: ["invoice_id"];
            isOneToOne: false;
            referencedRelation: "invoices";
            referencedColumns: ["id"];
          },
        ];
      };
      ops_actions: {
        Row: {
          action: string;
          actor_id: string | null;
          created_at: string;
          id: string;
          kind: string;
          params: Json;
          school_id: string;
          target_id: string | null;
        };
        Insert: {
          action: string;
          actor_id?: string | null;
          created_at?: string;
          id?: string;
          kind: string;
          params?: Json;
          school_id: string;
          target_id?: string | null;
        };
        Update: {
          action?: string;
          actor_id?: string | null;
          created_at?: string;
          id?: string;
          kind?: string;
          params?: Json;
          school_id?: string;
          target_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "ops_actions_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      payments: {
        Row: {
          amount_cents: number;
          attempt_no: number;
          created_at: string;
          failure_code: string | null;
          failure_message: string | null;
          family_id: string;
          id: string;
          invoice_id: string;
          journal_entry_id: string | null;
          school_id: string;
          status: string;
          stripe_payment_intent_id: string;
          updated_at: string;
        };
        Insert: {
          amount_cents: number;
          attempt_no: number;
          created_at?: string;
          failure_code?: string | null;
          failure_message?: string | null;
          family_id: string;
          id?: string;
          invoice_id: string;
          journal_entry_id?: string | null;
          school_id: string;
          status?: string;
          stripe_payment_intent_id: string;
          updated_at?: string;
        };
        Update: {
          amount_cents?: number;
          attempt_no?: number;
          created_at?: string;
          failure_code?: string | null;
          failure_message?: string | null;
          family_id?: string;
          id?: string;
          invoice_id?: string;
          journal_entry_id?: string | null;
          school_id?: string;
          status?: string;
          stripe_payment_intent_id?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payments_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "payments_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "payments_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "payments_invoice_same_school_fk";
            columns: ["invoice_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "invoices";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "payments_journal_entry_id_fkey";
            columns: ["journal_entry_id"];
            isOneToOne: false;
            referencedRelation: "journal_entries";
            referencedColumns: ["id"];
          },
        ];
      };
      profiles: {
        Row: {
          created_at: string;
          email: string;
          full_name: string;
          id: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          email: string;
          full_name?: string;
          id: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          email?: string;
          full_name?: string;
          id?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      schools: {
        Row: {
          billing_day: number;
          created_at: string;
          id: string;
          name: string;
          timezone: string;
          updated_at: string;
        };
        Insert: {
          billing_day?: number;
          created_at?: string;
          id?: string;
          name: string;
          timezone?: string;
          updated_at?: string;
        };
        Update: {
          billing_day?: number;
          created_at?: string;
          id?: string;
          name?: string;
          timezone?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      student_discounts: {
        Row: {
          created_at: string;
          discount_id: string;
          id: string;
          school_id: string;
          student_id: string;
        };
        Insert: {
          created_at?: string;
          discount_id: string;
          id?: string;
          school_id: string;
          student_id: string;
        };
        Update: {
          created_at?: string;
          discount_id?: string;
          id?: string;
          school_id?: string;
          student_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "student_discounts_discount_same_school_fk";
            columns: ["discount_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "discounts";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "student_discounts_student_same_school_fk";
            columns: ["student_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "students";
            referencedColumns: ["id", "school_id"];
          },
        ];
      };
      students: {
        Row: {
          created_at: string;
          family_id: string;
          first_name: string;
          grade: string;
          id: string;
          last_name: string;
          school_id: string;
          status: string;
          updated_at: string;
        };
        Insert: {
          created_at?: string;
          family_id: string;
          first_name: string;
          grade: string;
          id?: string;
          last_name: string;
          school_id: string;
          status?: string;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          family_id?: string;
          first_name?: string;
          grade?: string;
          id?: string;
          last_name?: string;
          school_id?: string;
          status?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "students_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "families";
            referencedColumns: ["id", "school_id"];
          },
          {
            foreignKeyName: "students_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_balances";
            referencedColumns: ["family_id", "school_id"];
          },
          {
            foreignKeyName: "students_family_same_school_fk";
            columns: ["family_id", "school_id"];
            isOneToOne: false;
            referencedRelation: "family_list";
            referencedColumns: ["id", "school_id"];
          },
        ];
      };
      webhook_events: {
        Row: {
          duplicate_count: number;
          error: string | null;
          id: string;
          last_duplicate_at: string | null;
          payload: Json;
          processed_at: string | null;
          received_at: string;
          school_id: string | null;
          status: string;
          stripe_event_id: string;
          type: string;
          updated_at: string;
        };
        Insert: {
          duplicate_count?: number;
          error?: string | null;
          id?: string;
          last_duplicate_at?: string | null;
          payload: Json;
          processed_at?: string | null;
          received_at?: string;
          school_id?: string | null;
          status?: string;
          stripe_event_id: string;
          type: string;
          updated_at?: string;
        };
        Update: {
          duplicate_count?: number;
          error?: string | null;
          id?: string;
          last_duplicate_at?: string | null;
          payload?: Json;
          processed_at?: string | null;
          received_at?: string;
          school_id?: string | null;
          status?: string;
          stripe_event_id?: string;
          type?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "webhook_events_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      worker_heartbeats: {
        Row: {
          jobs_processed: number;
          last_seen_at: string;
          started_at: string;
          stopped_at: string | null;
          version: string;
          worker_id: string;
        };
        Insert: {
          jobs_processed?: number;
          last_seen_at?: string;
          started_at?: string;
          stopped_at?: string | null;
          version?: string;
          worker_id: string;
        };
        Update: {
          jobs_processed?: number;
          last_seen_at?: string;
          started_at?: string;
          stopped_at?: string | null;
          version?: string;
          worker_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      family_balances: {
        Row: {
          balance_cents: number | null;
          family_id: string | null;
          school_id: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "families_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      family_list: {
        Row: {
          balance_cents: number | null;
          billing_email: string | null;
          created_at: string | null;
          has_past_due: boolean | null;
          id: string | null;
          name: string | null;
          school_id: string | null;
          status: string | null;
          student_names: string | null;
        };
        Insert: {
          balance_cents?: never;
          billing_email?: string | null;
          created_at?: string | null;
          has_past_due?: never;
          id?: string | null;
          name?: string | null;
          school_id?: string | null;
          status?: string | null;
          student_names?: never;
        };
        Update: {
          balance_cents?: never;
          billing_email?: string | null;
          created_at?: string | null;
          has_past_due?: never;
          id?: string | null;
          name?: string | null;
          school_id?: string | null;
          status?: string | null;
          student_names?: never;
        };
        Relationships: [
          {
            foreignKeyName: "families_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
      ledger_health: {
        Row: {
          entries: number | null;
          entries_without_lines: number | null;
          imbalanced_entries: number | null;
          school_id: string | null;
          total_cents: number | null;
        };
        Relationships: [
          {
            foreignKeyName: "journal_entries_school_id_fkey";
            columns: ["school_id"];
            isOneToOne: false;
            referencedRelation: "schools";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Functions: {
      [_ in never]: never;
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
